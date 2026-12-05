"""Calibrate default fusion weights, probability threshold, and bare-soil suppression
STRICTLY on the 8 development points (04_validation/dev_examples.gpkg).

NEVER loads or accesses 04_validation/validation_points.csv or validation_points.gpkg.
Saves calibrated defaults and tuning rationale to backend/config/defaults.json.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import geopandas as gpd
import numpy as np
from rasterio.transform import Affine
from scipy import ndimage

from backend.engine.segmenter import SegmentationParams, fuse_score
from backend.config.settings import (
    AppPaths,
    DEFAULTS_JSON_PATH,
    DEFAULT_MMU_M2,
    PROJECTED_CRS,
    VALIDATION_MATCH_TOLERANCE_M,
)


def _eval_dev_points(
    score: np.ndarray,
    valid_mask: np.ndarray,
    transform: Affine,
    dev_gdf: gpd.GeoDataFrame,
    prob_threshold: float,
    mmu_m2: float,
) -> dict:
    """Evaluate a candidate threshold strictly on the 8 dev points (inside or <=10m of post-MMU mask)."""
    raw_bin = (score >= prob_threshold) & valid_mask
    structure = np.ones((3, 3), dtype=np.int8)
    labeled, n_comp = ndimage.label(raw_bin, structure=structure)
    min_pixels = max(1, int(math.ceil(mmu_m2 / 100.0)))
    if n_comp > 0:
        counts = np.bincount(labeled.ravel())
        counts[0] = 0
        keep = counts >= min_pixels
        kept_mask = keep[labeled]
        site_count = int(keep.sum())
    else:
        kept_mask = np.zeros_like(raw_bin)
        site_count = 0

    # Dilate by 1 pixel (10 m) with 8-connectivity to match exact <= 10m validation rule
    dilated = ndimage.binary_dilation(kept_mask, structure=structure)
    h, w = kept_mask.shape
    inv_t = ~transform

    tp = fp = fn = tn = unc_flagged = unc_total = 0
    per_point = []
    for _, row in dev_gdf.iterrows():
        geom = row.geometry
        col_f, row_f = inv_t * (geom.x, geom.y)
        r = int(np.clip(math.floor(row_f), 0, h - 1))
        c = int(np.clip(math.floor(col_f), 0, w - 1))
        flagged = bool(dilated[r, c])
        lbl = str(row["label"]).strip().lower()
        if lbl == "uncertain":
            unc_total += 1
            if flagged:
                unc_flagged += 1
        elif lbl == "construction_change":
            if flagged:
                tp += 1
            else:
                fn += 1
        else:
            if flagged:
                fp += 1
            else:
                tn += 1
        per_point.append(
            {
                "label": lbl,
                "flagged": flagged,
                "score_at_point": round(float(score[r, c]), 4),
            }
        )

    precision = tp / max(tp + fp, 1)
    recall = tp / max(tp + fn, 1)
    f1 = 2.0 * precision * recall / max(precision + recall, 1e-6)
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "unc_flagged": unc_flagged,
        "unc_total": unc_total,
        "f1": round(f1, 4),
        "site_count": site_count,
        "total_changed_pixels": int(kept_mask.sum()),
        "per_point": per_point,
    }


def tune_on_dev_examples(paths: AppPaths, mmu_m2: float = DEFAULT_MMU_M2) -> dict:
    """Grid-search fusion weights, bare-soil suppression, and threshold ONLY on dev_examples.gpkg."""
    cache = paths.cache_dir
    meta = json.loads((cache / "preprocess_meta.json").read_text(encoding="utf-8"))
    transform = Affine(*meta["transform"])

    valid_mask = np.load(cache / "valid_mask.npy")
    prob_btc = np.load(cache / "prob_btc_oscd.npy")
    prob_siam = np.load(cache / "prob_siamunet_sr.npy")
    spectral = np.load(cache / "spectral_score.npy")
    ag_soil = np.load(cache / "ag_soil_score.npy")

    dev_gdf = gpd.read_file(paths.dev_examples_gpkg)
    if str(dev_gdf.crs) != PROJECTED_CRS:
        dev_gdf = dev_gdf.to_crs(PROJECTED_CRS)

    print(f"[tune_dev] Loaded {len(dev_gdf)} development points (labels: {dev_gdf['label'].value_counts().to_dict()}).")

    # Inspect individual model signals at the 8 dev points (diagnostic printout for README)
    inv_t = ~transform
    h, w = valid_mask.shape
    dev_signals = []
    for idx, row in dev_gdf.iterrows():
        col_f, row_f = inv_t * (row.geometry.x, row.geometry.y)
        r = int(np.clip(math.floor(row_f), 0, h - 1))
        c = int(np.clip(math.floor(col_f), 0, w - 1))
        # Take max in 3x3 (10m neighborhood) to inspect local signal
        r0, r1 = max(0, r - 1), min(h, r + 2)
        c0, c1 = max(0, c - 1), min(w, c + 2)
        sig = {
            "dev_idx": int(idx),
            "label": str(row["label"]).strip().lower(),
            "btc_3x3_max": round(float(prob_btc[r0:r1, c0:c1].max()), 3),
            "siam_sr_3x3_max": round(float(prob_siam[r0:r1, c0:c1].max()), 3),
            "spectral_3x3_max": round(float(spectral[r0:r1, c0:c1].max()), 3),
            "ag_soil_center": round(float(ag_soil[r, c]), 3),
        }
        dev_signals.append(sig)
        print(f"  dev[{idx}] {sig['label']:20s} | BTC={sig['btc_3x3_max']:.3f} SiamSR={sig['siam_sr_3x3_max']:.3f} Spec={sig['spectral_3x3_max']:.3f} AgSoil={sig['ag_soil_center']:.3f}")

    # Small, documented grid (8 dev points cannot support a large search; see README "How constants were chosen").
    field_pixel_p = cache / "field_pixel.npy"
    field_pixel = np.load(field_pixel_p) if field_pixel_p.exists() else np.zeros_like(prob_btc)
    # Siamese U-Net output is ~0 on this pair, so it is excluded (weight 0) rather than tuned.
    weight_grid = [(0.50, 0.0, 0.50), (0.40, 0.0, 0.60), (0.30, 0.0, 0.70)]
    soil_grid = [0.35, 0.50]
    field_grid = [0.15, 0.25, 0.35]
    thresh_grid = [0.50, 0.55, 0.60, 0.65, 0.70]

    best_obj = -1e9
    best_cfg: dict | None = None
    best_eval: dict | None = None

    for w_btc, w_siam, w_spec in weight_grid:
        for soil_sup in soil_grid:
            for wf in field_grid:
                prm = SegmentationParams(model_mode="hybrid", soil_suppression=soil_sup, weight_btc=w_btc,
                                         weight_siamunet_sr=w_siam, weight_spectral=w_spec, field_penalty=wf)
                score = fuse_score(prob_btc, prob_siam, spectral, ag_soil, field_pixel, valid_mask, prm)
                for thr in thresh_grid:
                    ev = _eval_dev_points(score, valid_mask, transform, dev_gdf, thr, mmu_m2)
                    # Dev points: reward TP, punish FP harder; keep the queue reviewable (<= ~1500 sites);
                    # tiny tie-breakers prefer milder penalties and the middle of the threshold range.
                    queue_penalty = max(0.0, (ev["site_count"] - 1500) / 1000.0) + (0.5 if ev["site_count"] < 40 else 0.0)
                    obj = ev["tp"] - 1.5 * ev["fp"] - queue_penalty - 0.02 * abs(thr - 0.60) - 0.05 * wf
                    if obj > best_obj:
                        best_obj = obj
                        best_cfg = {
                            "model_mode": "hybrid",
                            "prob_threshold": thr,
                            "soil_suppression": soil_sup,
                            "field_penalty": wf,
                            "mmu_m2": mmu_m2,
                            "weight_btc": w_btc,
                            "weight_siamunet_sr": w_siam,
                            "weight_spectral": w_spec,
                        }
                        best_eval = ev

    assert best_cfg is not None and best_eval is not None
    result = {
        **best_cfg,
        "tuned_on": "04_validation/dev_examples.gpkg (8 development points strictly; 26 validation points untouched)",
        "dev_evaluation": best_eval,
        "dev_point_signals": dev_signals,
    }
    DEFAULTS_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    DEFAULTS_JSON_PATH.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(
        f"[tune_dev] Selected defaults: thr={best_cfg['prob_threshold']}, soil_sup={best_cfg['soil_suppression']}, "
        f"field_pen={best_cfg['field_penalty']}, weights=({best_cfg['weight_btc']}, {best_cfg['weight_siamunet_sr']}, {best_cfg['weight_spectral']}) "
        f"-> dev TP={best_eval['tp']} FP={best_eval['fp']} FN={best_eval['fn']} TN={best_eval['tn']} "
        f"(F1={best_eval['f1']}, queue={best_eval['site_count']} sites)"
    )
    return result
