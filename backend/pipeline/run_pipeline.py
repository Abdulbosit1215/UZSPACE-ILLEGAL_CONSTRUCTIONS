"""End-to-end reproducible CLI pipeline for Construction Change Review Queue.

Steps:
1. Download & verify open-source pretrained weights (SEN2SRLite 2.5m, SiamUnet_diff, BTC-B_oscd96)
2. Preprocess Sentinel-2B L2A pair clipped to 01_aoi/pilot_boundary.gpkg (EPSG:32642)
3. Run 4x super-resolution (10m -> 2.5m) + dual neural segmentation inference
4. Tune default parameters strictly on 04_validation/dev_examples.gpkg (8 dev points only)
5. Run segmentation with tuned defaults and write all required Stage 1 deliverables to outputs/
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from backend.config.settings import get_paths, load_tuned_defaults
from backend.pipeline.extra_features import run_extra_features
from backend.pipeline.cadastre_rasters import run_cadastre_rasters
from backend.engine.segmenter import ChangeDetectionEngine, SegmentationParams, write_challenge_outputs
from backend.pipeline.tune_dev import tune_on_dev_examples


def run_full_pipeline(data_pack_dir: Path | None = None, force: bool = False, skip_tune: bool = False,
                      outputs_only: bool = False) -> dict:
    paths = get_paths(data_pack_dir)
    if not paths.data_pack_dir.exists():
        raise FileNotFoundError(
            f"Data pack directory not found: {paths.data_pack_dir}. "
            "Set DATA_PACK_DIR or pass --data-dir pointing to the unpacked uzspace_ch2_new_tashkent_pack folder."
        )

    if outputs_only:
        # Re-run tuning (optional) + segmentation + output writing from the existing cache/ (no model inference).
        preprocess_meta = inference_meta = extra_meta = {"skipped": "outputs-only"}
    else:
        from backend.pipeline.fetch_weights import fetch_all_weights
        from backend.pipeline.inference import run_all_inference
        from backend.pipeline.preprocess import run_preprocessing

        fetch_all_weights(paths.weights_dir, verify_load=True)
        preprocess_meta = run_preprocessing(paths, force=force)
        inference_meta = run_all_inference(paths, force=force)
        extra_meta = run_extra_features(paths, force=force)   # field-likeness, texture, OSM context, optional spring scene
        run_cadastre_rasters(paths, force=force)   # optional national-cadastre cross-check

    if not skip_tune:
        tuned = tune_on_dev_examples(paths)
    else:
        tuned = load_tuned_defaults()

    engine = ChangeDetectionEngine(paths)
    params = SegmentationParams(
        model_mode=tuned.get("model_mode", "hybrid"),
        prob_threshold=float(tuned["prob_threshold"]),
        soil_suppression=float(tuned["soil_suppression"]),
        field_penalty=float(tuned.get("field_penalty", 0.15)),
        mmu_m2=float(tuned["mmu_m2"]),
        weight_btc=float(tuned["weight_btc"]),
        weight_siamunet_sr=float(tuned["weight_siamunet_sr"]),
        weight_spectral=float(tuned["weight_spectral"]),
    )
    result = engine.analyze(params, include_geojson=False)
    written = write_challenge_outputs(result, paths.outputs_dir)

    print("\n=== PIPELINE SUMMARY (Tuned strictly on 8 dev points) ===")
    print(json.dumps(result["summary"], indent=2))
    print("\n=== WRITTEN OUTPUTS ===")
    for k, v in written.items():
        print(f"  {k}: {v}")

    return {
        "preprocess": preprocess_meta,
        "inference": inference_meta,
        "extra_features": extra_meta,
        "tuned": tuned,
        "summary": result["summary"],
        "outputs": written,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run full Construction Change Review Queue pipeline.")
    parser.add_argument("--data-dir", type=Path, default=None, help="Path to unpacked uzspace_ch2_new_tashkent_pack")
    parser.add_argument("--force", action="store_true", help="Recompute cached rasters and inference from scratch")
    parser.add_argument("--outputs-only", action="store_true", help="Skip weights/inference; rebuild outputs/ from existing cache/")
    parser.add_argument("--skip-tune", action="store_true", help="Use existing defaults.json without re-tuning")
    args = parser.parse_args()
    run_full_pipeline(data_pack_dir=args.data_dir, force=args.force, skip_tune=args.skip_tune, outputs_only=args.outputs_only)


if __name__ == "__main__":
    main()
