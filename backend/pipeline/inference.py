"""Deep learning 4x super-resolution (ESA OpenSR SEN2SRLite) and bi-temporal segmentation inference.

Runs two genuinely pretrained open-source models + ESA OpenSR 2.5m super-resolution:
1. ESAOpenSR SEN2SRLite (NonReference_RGBN_x4, CC0-1.0)
   - Enhances Sentinel-2 10m [B04, B03, B02, B08] -> 2.5m (4x smaller pixel size)
   - Streams crisp 2.5m RGBA tiled GeoTIFFs with overviews directly to cache/
2. HZDR-FWGEL/UCD-LEVIRCD256-SiamUDiff (Siamese U-Net Difference, LEVIR-CD)
   - Runs tiled bi-temporal segmentation on the 2.5m SEN2SR RGB pair (shrinking domain gap)
   - Aggregates 2.5m change probabilities cleanly back onto the canonical 10m EPSG:32642 grid
3. blaz-r/BTC-B_oscd96 (MIT, IEEE TGRS 2025, Swin-Base + SubDiff + UperNet)
   - Trained natively on Copernicus Sentinel-2 OSCD; runs tiled inference on 10m Sentinel-2 RGB
   - Produces continuous [0, 1] change probability map aligned to EPSG:32642
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import Affine
from rasterio.windows import Window
import torch
import torch.nn.functional as F

from backend.config.settings import AppPaths, NODATA_UINT16, REFLECTANCE_SCALE
from backend.models.btc_oscd import BTCChangeDetector, load_btc_oscd
from backend.models.sen2sr_lite import load_sen2sr_lite
from backend.models.siam_unet_diff import load_siam_unet_diff
from backend.pipeline.fetch_weights import fetch_all_weights


def _to_rgb_01(r: np.ndarray, g: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Convert surface reflectance RGB to consistent [0, 1] visual-range tensor (3, H, W)."""
    rgb = np.stack([r, g, b], axis=0)
    out = np.clip((rgb - 0.015) / (0.315 - 0.015), 0.0, 1.0)
    return np.power(out, 0.88).astype(np.float32)


def _cosine_window_2d(h: int, w: int) -> np.ndarray:
    wy = np.hanning(h + 2)[1:-1].astype(np.float32)
    wx = np.hanning(w + 2)[1:-1].astype(np.float32)
    return np.outer(wy, wx) + 1e-4


def _tile_starts(length: int, tile: int, stride: int) -> list[int]:
    if length <= tile:
        return [0]
    starts = list(range(0, length - tile + 1, stride))
    if starts[-1] != length - tile:
        starts.append(length - tile)
    return starts


def run_sen2sr_and_siamunet(paths: AppPaths, weights: dict[str, Path], device: str, force: bool = False) -> dict:
    """Run ESA SEN2SRLite 4x SR (10m -> 2.5m) + SiamUnet_diff segmentation on 2.5m RGB tiles."""
    cache = paths.cache_dir
    sr_p1_path = cache / "sen2sr_2023_2_5m_rgb.tif"
    sr_p2_path = cache / "sen2sr_2025_2_5m_rgb.tif"
    prob_siam_path = cache / "prob_siamunet_sr.npy"

    if not force and sr_p1_path.exists() and sr_p2_path.exists() and prob_siam_path.exists():
        print("[inference] Using cached ESA SEN2SRLite 2.5m rasters and SiamUnet_diff probabilities.")
        return {"cached": True, "device": device}

    t0 = time.perf_counter()
    print(f"[inference] Loading ESA SEN2SRLite (4x 10m->2.5m) & SiamUnet_diff on {device}...")
    sr_model = load_sen2sr_lite(weights["sen2sr_model"], weights["sen2sr_hc"], device=device)
    siam_model = load_siam_unet_diff(weights["siamunet_diff"], device=device)

    valid_mask = np.load(cache / "valid_mask.npy")
    with rasterio.open(paths.s2_p1_tif) as src1, rasterio.open(paths.s2_p2_tif) as src2:
        h, w = src1.shape
        transform_10m = src1.transform
        crs = src1.crs
        # Band order in source: 1=B02, 2=B03, 3=B04, 4=B08
        # SEN2SRLite expects [B04, B03, B02, B08]
        p1_raw = src1.read([3, 2, 1, 4])
        p2_raw = src2.read([3, 2, 1, 4])

    p1_rgbn = np.where(p1_raw == NODATA_UINT16, 0.0, p1_raw.astype(np.float32) / REFLECTANCE_SCALE)
    p2_rgbn = np.where(p2_raw == NODATA_UINT16, 0.0, p2_raw.astype(np.float32) / REFLECTANCE_SCALE)
    p1_rgbn = np.clip(p1_rgbn, 0.0, 1.5)
    p2_rgbn = np.clip(p2_rgbn, 0.0, 1.5)

    scale = 4
    h_sr, w_sr = h * scale, w * scale
    transform_sr = Affine(
        transform_10m.a / scale,
        transform_10m.b,
        transform_10m.c,
        transform_10m.d,
        transform_10m.e / scale,
        transform_10m.f,
    )
    sr_profile = {
        "driver": "GTiff",
        "height": h_sr,
        "width": w_sr,
        "count": 4,
        "dtype": "uint8",
        "crs": crs,
        "transform": transform_sr,
        "tiled": True,
        "blockxsize": 256,
        "blockysize": 256,
        "compress": "deflate",
        "photometric": "RGB",
    }

    # Tile geometry: 128x128 LR -> 512x512 SR, keep inner 96x96 LR (384x384 SR) to remove FFT border ring
    tile_lr = 128
    pad_lr = 16
    core_lr = tile_lr - 2 * pad_lr  # 96

    p1_pad = np.pad(p1_rgbn, ((0, 0), (pad_lr, pad_lr), (pad_lr, pad_lr)), mode="reflect")
    p2_pad = np.pad(p2_rgbn, ((0, 0), (pad_lr, pad_lr), (pad_lr, pad_lr)), mode="reflect")

    prob_siam_10m = np.zeros((h, w), dtype=np.float32)
    y_steps = list(range(0, h, core_lr))
    x_steps = list(range(0, w, core_lr))
    total_tiles = len(y_steps) * len(x_steps)
    print(f"[inference] Processing {total_tiles} tiles ({h}x{w} -> {h_sr}x{w_sr} at 2.5m) with SEN2SRLite + SiamUnet_diff...")

    use_cuda = device == "cuda"
    mean_t = torch.tensor([0.485, 0.456, 0.406], device=device).view(1, 3, 1, 1)
    std_t = torch.tensor([0.229, 0.224, 0.225], device=device).view(1, 3, 1, 1)

    with (
        rasterio.open(sr_p1_path, "w", **sr_profile) as dst1,
        rasterio.open(sr_p2_path, "w", **sr_profile) as dst2,
        torch.inference_mode(),
    ):
        done = 0
        for y0 in y_steps:
            bh = min(core_lr, h - y0)
            for x0 in x_steps:
                bw = min(core_lr, w - x0)
                # Extract 128x128 LR patch centered on [y0:y0+core_lr, x0:x0+core_lr]
                patch1 = p1_pad[:, y0 : y0 + tile_lr, x0 : x0 + tile_lr]
                patch2 = p2_pad[:, y0 : y0 + tile_lr, x0 : x0 + tile_lr]
                # Pad bottom/right edge tiles cleanly if shorter than 128
                ph, pw = patch1.shape[1], patch1.shape[2]
                if ph < tile_lr or pw < tile_lr:
                    patch1 = np.pad(patch1, ((0, 0), (0, tile_lr - ph), (0, tile_lr - pw)), mode="reflect")
                    patch2 = np.pad(patch2, ((0, 0), (0, tile_lr - ph), (0, tile_lr - pw)), mode="reflect")

                # Skip completely out-of-AOI tiles for speed
                tile_valid = valid_mask[y0 : y0 + bh, x0 : x0 + bw]
                if not np.any(tile_valid):
                    done += 1
                    continue

                lr_batch = torch.from_numpy(np.stack([patch1, patch2], axis=0)).to(device, non_blocking=True)
                sr_batch = sr_model(lr_batch)  # (2, 4, 512, 512) float32 with HardConstraint

                # Convert 2.5m SR RGB to consistent [0, 1] display/model range
                sr_rgb = sr_batch[:, :3, :, :]
                sr_vis = torch.clamp((sr_rgb - 0.015) / (0.315 - 0.015), 0.0, 1.0).pow(0.88)

                # Run SiamUnet_diff on 2.5m RGB (512x512 -> batch of four 256x256 quadrants matching training size)
                sr_norm = (sr_vis - mean_t) / std_t
                a_norm, b_norm = sr_norm[0:1], sr_norm[1:2]
                a_quads = torch.cat(
                    [
                        a_norm[:, :, 0:256, 0:256],
                        a_norm[:, :, 0:256, 256:512],
                        a_norm[:, :, 256:512, 0:256],
                        a_norm[:, :, 256:512, 256:512],
                    ],
                    dim=0,
                )
                b_quads = torch.cat(
                    [
                        b_norm[:, :, 0:256, 0:256],
                        b_norm[:, :, 0:256, 256:512],
                        b_norm[:, :, 256:512, 0:256],
                        b_norm[:, :, 256:512, 256:512],
                    ],
                    dim=0,
                )
                if use_cuda:
                    with torch.amp.autocast("cuda", dtype=torch.float16):
                        q_probs = siam_model.predict_proba(a_quads, b_quads).float()
                else:
                    q_probs = siam_model.predict_proba(a_quads, b_quads).float()

                prob_512 = torch.zeros((1, 1, 512, 512), device=device, dtype=torch.float32)
                prob_512[0, 0, 0:256, 0:256] = q_probs[0]
                prob_512[0, 0, 0:256, 256:512] = q_probs[1]
                prob_512[0, 0, 256:512, 0:256] = q_probs[2]
                prob_512[0, 0, 256:512, 256:512] = q_probs[3]

                # Crop inner core (64..64+bh*4, 64..64+bw*4) and aggregate 4x4 -> 10m grid
                p_off = pad_lr * scale
                prob_core_sr = prob_512[:, :, p_off : p_off + bh * scale, p_off : p_off + bw * scale]
                prob_core_10m = F.avg_pool2d(prob_core_sr, kernel_size=scale, stride=scale)[0, 0].cpu().numpy()
                prob_siam_10m[y0 : y0 + bh, x0 : x0 + bw] = prob_core_10m

                # Write crisp 2.5m RGBA tiles directly to GeoTIFFs
                vis_np = (
                    (sr_vis[:, :, p_off : p_off + bh * scale, p_off : p_off + bw * scale] * 255.0)
                    .round()
                    .clamp(0, 255)
                    .to(torch.uint8)
                    .cpu()
                    .numpy()
                )
                alpha_sr = np.repeat(np.repeat(np.where(tile_valid, 255, 0).astype(np.uint8), scale, axis=0), scale, axis=1)
                win = Window(x0 * scale, y0 * scale, bw * scale, bh * scale)
                rgba1 = np.concatenate([vis_np[0], alpha_sr[None, :, :]], axis=0)
                rgba2 = np.concatenate([vis_np[1], alpha_sr[None, :, :]], axis=0)
                rgba1[:3, alpha_sr == 0] = 0
                rgba2[:3, alpha_sr == 0] = 0
                dst1.write(rgba1, window=win)
                dst2.write(rgba2, window=win)

                done += 1
                if done % 100 == 0 or done == total_tiles:
                    print(f"[inference] SEN2SR + SiamUNet progress: {done}/{total_tiles} tiles")

        print("[inference] Building 2.5m GeoTIFF overview pyramids...")
        dst1.build_overviews([2, 4, 8, 16, 32], Resampling.average)
        dst1.update_tags(ns="rio_overview", resampling="average")
        dst2.build_overviews([2, 4, 8, 16, 32], Resampling.average)
        dst2.update_tags(ns="rio_overview", resampling="average")

    prob_siam_10m[~valid_mask] = 0.0
    np.save(prob_siam_path, prob_siam_10m)

    del sr_model, siam_model
    if use_cuda:
        torch.cuda.empty_cache()

    elapsed = time.perf_counter() - t0
    print(f"[inference] SEN2SRLite 2.5m + SiamUnet_diff complete in {elapsed:.1f}s.")
    return {
        "cached": False,
        "device": device,
        "elapsed_s": round(elapsed, 2),
        "prob_siam_mean": float(prob_siam_10m[valid_mask].mean()),
        "prob_siam_p95": float(np.percentile(prob_siam_10m[valid_mask], 95)),
    }


def run_btc_oscd(paths: AppPaths, weights: dict[str, Path], device: str, force: bool = False) -> dict:
    """Run blaz-r/BTC-B_oscd96 (Swin-Base + SubDiff + UperNet) sliding-window inference on 10m S2 RGB."""
    cache = paths.cache_dir
    prob_btc_path = cache / "prob_btc_oscd.npy"
    if not force and prob_btc_path.exists():
        print("[inference] Using cached BTC-B_oscd96 probability raster.")
        return {"cached": True, "device": device}

    t0 = time.perf_counter()
    print(f"[inference] Loading blaz-r/BTC-B_oscd96 (Sentinel-2 OSCD) on {device}...")
    model = load_btc_oscd(weights["btc_oscd_weights"], weights["btc_oscd_backbone_cfg"], device=device)

    valid_mask = np.load(cache / "valid_mask.npy")
    with rasterio.open(paths.s2_p1_tif) as src1, rasterio.open(paths.s2_p2_tif) as src2:
        h, w = src1.shape
        # RGB = B04(3), B03(2), B02(1)
        p1_raw = src1.read([3, 2, 1])
        p2_raw = src2.read([3, 2, 1])

    p1 = np.where(p1_raw == NODATA_UINT16, 0.0, p1_raw.astype(np.float32) / REFLECTANCE_SCALE)
    p2 = np.where(p2_raw == NODATA_UINT16, 0.0, p2_raw.astype(np.float32) / REFLECTANCE_SCALE)
    rgb1 = _to_rgb_01(p1[0], p1[1], p1[2])
    rgb2 = _to_rgb_01(p2[0], p2[1], p2[2])

    mean = np.array(BTCChangeDetector.IMAGENET_MEAN, dtype=np.float32).reshape(3, 1, 1)
    std = np.array(BTCChangeDetector.IMAGENET_STD, dtype=np.float32).reshape(3, 1, 1)
    rgb1 = (rgb1 - mean) / std
    rgb2 = (rgb2 - mean) / std

    tile = 256
    stride = 192
    ys = _tile_starts(h, tile, stride)
    xs = _tile_starts(w, tile, stride)
    coords = [(y, x) for y in ys for x in xs if np.any(valid_mask[y : y + tile, x : x + tile])]
    blend_w = _cosine_window_2d(tile, tile)

    accum = np.zeros((h, w), dtype=np.float32)
    weight_sum = np.zeros((h, w), dtype=np.float32)

    use_cuda = device == "cuda"
    batch_size = 2 if use_cuda else 1
    print(f"[inference] Running BTC-B_oscd96 over {len(coords)} active 256x256 tiles (batch={batch_size})...")

    with torch.inference_mode():
        for i in range(0, len(coords), batch_size):
            batch_coords = coords[i : i + batch_size]
            a_list = [rgb1[:, y : y + tile, x : x + tile] for (y, x) in batch_coords]
            b_list = [rgb2[:, y : y + tile, x : x + tile] for (y, x) in batch_coords]
            a_t = torch.from_numpy(np.stack(a_list, axis=0)).to(device, non_blocking=True)
            b_t = torch.from_numpy(np.stack(b_list, axis=0)).to(device, non_blocking=True)

            if use_cuda:
                with torch.amp.autocast("cuda", dtype=torch.float16):
                    probs = model.predict_proba(a_t, b_t).float().cpu().numpy()
            else:
                probs = model.predict_proba(a_t, b_t).float().cpu().numpy()

            for (y, x), pr in zip(batch_coords, probs):
                accum[y : y + tile, x : x + tile] += pr * blend_w
                weight_sum[y : y + tile, x : x + tile] += blend_w

            done = min(i + batch_size, len(coords))
            if done % 40 == 0 or done == len(coords):
                print(f"[inference] BTC-B_oscd96 progress: {done}/{len(coords)} tiles")

    prob_btc = np.where(weight_sum > 0, accum / np.maximum(weight_sum, 1e-6), 0.0).astype(np.float32)
    prob_btc[~valid_mask] = 0.0
    np.save(prob_btc_path, prob_btc)

    del model
    if use_cuda:
        torch.cuda.empty_cache()

    elapsed = time.perf_counter() - t0
    print(f"[inference] BTC-B_oscd96 complete in {elapsed:.1f}s.")
    return {
        "cached": False,
        "device": device,
        "elapsed_s": round(elapsed, 2),
        "prob_btc_mean": float(prob_btc[valid_mask].mean()),
        "prob_btc_p95": float(np.percentile(prob_btc[valid_mask], 95)),
    }


def run_all_inference(paths: AppPaths, force: bool = False) -> dict:
    weights = fetch_all_weights(paths.weights_dir, verify_load=False)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    res_sr = run_sen2sr_and_siamunet(paths, weights, device=device, force=force)
    res_btc = run_btc_oscd(paths, weights, device=device, force=force)
    summary = {"device": device, "sen2sr_siamunet": res_sr, "btc_oscd": res_btc}
    (paths.cache_dir / "inference_meta.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary
