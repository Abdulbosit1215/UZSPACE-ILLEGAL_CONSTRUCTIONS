"""Download and verify open-source pretrained weights from Hugging Face.

Models fetched into weights/ (gitignored):
1. ESAOpenSR SEN2SRLite (NonReference_RGBN_x4) — CC0-1.0, 2.2 MB
   4x Sentinel-2 RGB+NIR super-resolution (10m -> 2.5m) with radiometric HardConstraint.
2. HZDR-FWGEL/UCD-LEVIRCD256-SiamUDiff — 5.17 MB
   Pretrained Daudt et al. Siamese U-Net Difference (LEVIR-CD 256x256).
3. blaz-r/BTC-B_oscd96 — MIT License, IEEE TGRS 2025, 462 MB
   Pretrained Swin-Base + SubDiff + UperNet trained directly on Copernicus Sentinel-2 OSCD.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from huggingface_hub import hf_hub_download

from backend.config.settings import get_paths


WEIGHT_SPECS = {
    "sen2sr_model": {
        "repo_id": "tacofoundation/SEN2SR",
        "filename": "SEN2SRLite/NonReference_RGBN_x4/model.safetensor",
        "local_rel": "sen2sr/model.safetensor",
    },
    "sen2sr_hc": {
        "repo_id": "tacofoundation/SEN2SR",
        "filename": "SEN2SRLite/NonReference_RGBN_x4/hard_constraint.safetensor",
        "local_rel": "sen2sr/hard_constraint.safetensor",
    },
    "siamunet_diff": {
        "repo_id": "HZDR-FWGEL/UCD-LEVIRCD256-SiamUDiff",
        "filename": "model.safetensors",
        "local_rel": "siamunet_diff/model.safetensors",
    },
    "btc_oscd_weights": {
        "repo_id": "blaz-r/BTC-B_oscd96",
        "filename": "model.safetensors",
        "local_rel": "btc_oscd/model.safetensors",
    },
    "btc_oscd_backbone_cfg": {
        "repo_id": "facebook/mask2former-swin-base-IN21k-cityscapes-semantic",
        "filename": "config.json",
        "local_rel": "btc_oscd/backbone_config/config.json",
    },
}


def fetch_all_weights(weights_dir: Path | None = None, verify_load: bool = True) -> dict[str, Path]:
    paths = get_paths()
    wdir = Path(weights_dir) if weights_dir else paths.weights_dir
    wdir.mkdir(parents=True, exist_ok=True)

    resolved: dict[str, Path] = {}
    for key, spec in WEIGHT_SPECS.items():
        dest = wdir / spec["local_rel"]
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            print(f"[fetch_weights] Downloading {spec['repo_id']} :: {spec['filename']} -> {dest}")
            downloaded = hf_hub_download(
                repo_id=spec["repo_id"],
                filename=spec["filename"],
                local_dir=str(dest.parent),
            )
            dl_path = Path(downloaded)
            if dl_path.resolve() != dest.resolve():
                dl_path.replace(dest)
        else:
            print(f"[fetch_weights] Cached: {dest} ({dest.stat().st_size / 1e6:.2f} MB)")
        resolved[key] = dest

    if verify_load:
        import torch
        from backend.models.sen2sr_lite import load_sen2sr_lite
        from backend.models.siam_unet_diff import load_siam_unet_diff
        from backend.models.btc_oscd import load_btc_oscd

        device = "cuda" if torch.cuda.is_available() else "cpu"
        print(f"[fetch_weights] Verifying strict=True model loads on device={device}...")
        with torch.inference_mode():
            sr = load_sen2sr_lite(resolved["sen2sr_model"], resolved["sen2sr_hc"], device=device)
            sr_out = sr(torch.rand(1, 4, 128, 128, device=device) * 0.3)
            assert sr_out.shape == (1, 4, 512, 512), f"Unexpected SR shape: {sr_out.shape}"
            del sr, sr_out

            siam = load_siam_unet_diff(resolved["siamunet_diff"], device=device)
            siam_out = siam.predict_proba(
                torch.rand(1, 3, 256, 256, device=device),
                torch.rand(1, 3, 256, 256, device=device),
            )
            assert siam_out.shape == (1, 256, 256), f"Unexpected SiamUNet shape: {siam_out.shape}"
            del siam, siam_out

            btc = load_btc_oscd(
                resolved["btc_oscd_weights"],
                resolved["btc_oscd_backbone_cfg"],
                device=device,
            )
            btc_out = btc.predict_proba(
                torch.randn(1, 3, 256, 256, device=device),
                torch.randn(1, 3, 256, 256, device=device),
            )
            assert btc_out.shape == (1, 256, 256), f"Unexpected BTC shape: {btc_out.shape}"
            del btc, btc_out
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

        print("[fetch_weights] All 3 open-source pretrained models loaded with strict=True and passed forward checks.")

    return resolved


def main() -> None:
    parser = argparse.ArgumentParser(description="Download and verify pretrained remote-sensing model weights.")
    parser.add_argument("--weights-dir", type=Path, default=None)
    parser.add_argument("--no-verify", action="store_true")
    args = parser.parse_args()
    fetch_all_weights(args.weights_dir, verify_load=not args.no_verify)


if __name__ == "__main__":
    main()
