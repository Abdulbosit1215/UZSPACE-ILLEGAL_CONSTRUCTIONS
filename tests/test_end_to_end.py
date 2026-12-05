"""End-to-end verification tests for Construction Change Review Queue.

Validates:
1. Real cached neural + multispectral inference rasters (non-constant, valid [0, 1] range)
2. Required outputs/ artifacts exist, match 05_templates/ schemas, and share identical site_id sets
3. CRS correctness: candidate_sites.gpkg in EPSG:32642, review_queue lat/lon in EPSG:4326 inside polygons
4. 26-point diagnostic check: exactly 26 rows summing to 26 across 5 mutually exclusive categories,
   with Uncertain cases == 6 (matching suggested_label == 'uncertain')
5. Legal & ethical guardrails: status == 'requires_review' for every alert, zero prohibited terms
   in UI build, API responses, exports, and README
6. Live FastAPI re-thresholding API (/api/analyze), Slippy XYZ tiles (/api/tiles/), and exports (/api/export/)
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient
from pyproj import Transformer
from shapely.geometry import Point

from backend.app import app
from backend.config.settings import GEOGRAPHIC_CRS, PROJECTED_CRS, get_paths

PROHIBITED_TERMS = ("illegal", "unpermitted")


def test_cached_rasters_are_real_and_nontrivial():
    paths = get_paths()
    valid = np.load(paths.cache_dir / "valid_mask.npy")
    assert valid.dtype == bool
    assert int(valid.sum()) > 4_000_000, "Expected >4M valid 10m pixels in ~527 km2 AOI"

    for fname in ("prob_btc_oscd.npy", "prob_siamunet_sr.npy", "spectral_score.npy", "ag_soil_score.npy"):
        arr = np.load(paths.cache_dir / fname)
        assert arr.shape == valid.shape
        vals = arr[valid]
        assert float(vals.min()) >= 0.0
        assert float(vals.max()) <= 1.0
        assert float(vals.std()) > 0.01, f"{fname} appears constant/stubbed (std={vals.std()})"

    # Verify 4x ESA SEN2SR 2.5m super-resolved GeoTIFFs exist
    assert (paths.cache_dir / "sen2sr_2023_2_5m_rgb.tif").exists()
    assert (paths.cache_dir / "sen2sr_2025_2_5m_rgb.tif").exists()


def test_outputs_schema_crs_and_site_id_parity():
    paths = get_paths()
    out = paths.outputs_dir

    summary_path = out / "summary_metrics.csv"
    val_path = out / "validation_results.csv"
    queue_csv_path = out / "review_queue.csv"
    queue_geojson_path = out / "review_queue.geojson"
    gpkg_path = out / "candidate_sites.gpkg"

    for p in (summary_path, val_path, queue_csv_path, queue_geojson_path, gpkg_path):
        assert p.exists(), f"Missing required output: {p}"

    # 1. Summary metrics template parity
    summary_df = pd.read_csv(summary_path)
    assert list(summary_df.columns) == ["metric", "value", "unit", "notes"]
    metrics = dict(zip(summary_df["metric"], summary_df["value"]))
    required_metrics = {
        "candidate_change_sites_count",
        "candidate_change_total_area_m2",
        "candidate_change_total_area_ha",
        "diag_supported_detections",
        "diag_false_positives",
        "diag_missed_changes",
        "diag_correctly_unchanged",
        "diag_uncertain_cases",
    }
    assert required_metrics.issubset(metrics.keys())
    diag_sum = sum(
        int(metrics[k])
        for k in (
            "diag_supported_detections",
            "diag_false_positives",
            "diag_missed_changes",
            "diag_correctly_unchanged",
            "diag_uncertain_cases",
        )
    )
    assert diag_sum == 26, f"Diagnostic counts must sum to 26, got {diag_sum}"
    assert int(metrics["diag_uncertain_cases"]) == 6, "Uncertain cases must strictly equal the 6 uncertain reference points"

    # 2. Validation results CSV
    val_df = pd.read_csv(val_path)
    assert len(val_df) == 26
    assert list(val_df.columns) == ["point_id", "suggested_label", "model_output", "category"]
    assert set(val_df["model_output"].unique()).issubset({"requires_review", "not_flagged"})

    # 3. Review queue CSV + GeoJSON + Candidate Sites GPKG parity
    queue_df = pd.read_csv(queue_csv_path)
    gpkg_gdf = gpd.read_file(gpkg_path)
    gj_gdf = gpd.read_file(queue_geojson_path)

    assert len(queue_df) == len(gpkg_gdf) == len(gj_gdf) == int(metrics["candidate_change_sites_count"])
    assert len(queue_df) > 0, "Expected non-empty post-MMU candidate site queue"
    assert set(queue_df["site_id"]) == set(gpkg_gdf["site_id"]) == set(gj_gdf["site_id"])

    # CRS verification
    assert str(gpkg_gdf.crs) == PROJECTED_CRS
    assert str(gj_gdf.crs) == GEOGRAPHIC_CRS

    # Status invariant + site-specific priority_reason for at least top 20
    assert (queue_df["status"] == "requires_review").all()
    top_n = min(20, len(queue_df))
    top_reasons = queue_df.head(top_n)["priority_reason"].astype(str)
    assert (top_reasons.str.len() > 25).all()
    assert top_reasons.nunique() == top_n, "Top 20 priority_reason entries must be site-specific"

    # Representative point containment check in EPSG:32642 (sample top 25 sites)
    to_utm = Transformer.from_crs(GEOGRAPHIC_CRS, PROJECTED_CRS, always_xy=True)
    gpkg_by_id = gpkg_gdf.set_index("site_id")
    for _, row in queue_df.head(25).iterrows():
        x, y = to_utm.transform(float(row["lon"]), float(row["lat"]))
        geom = gpkg_by_id.loc[row["site_id"], "geometry"]
        assert geom.buffer(1.0).contains(Point(x, y)), f"Representative point for {row['site_id']} not inside polygon"


def test_zero_prohibited_terms_in_outputs_and_frontend():
    paths = get_paths()
    files_to_scan = [
        paths.outputs_dir / "summary_metrics.csv",
        paths.outputs_dir / "validation_results.csv",
        paths.outputs_dir / "review_queue.csv",
        paths.outputs_dir / "review_queue.geojson",
    ]
    # Also scan frontend source code
    fe_src = paths.project_root / "frontend" / "src"
    if fe_src.exists():
        files_to_scan.extend(fe_src.rglob("*.ts"))
        files_to_scan.extend(fe_src.rglob("*.tsx"))
    readme = paths.project_root / "README.md"
    if readme.exists():
        files_to_scan.append(readme)
    design_md = paths.project_root / "DESIGN.md"
    if design_md.exists():
        files_to_scan.append(design_md)

    for fp in files_to_scan:
        if not fp.exists():
            continue
        text = fp.read_text(encoding="utf-8", errors="ignore").lower()
        for term in PROHIBITED_TERMS:
            assert term not in text, f"Prohibited term '{term}' found in {fp}"


def test_live_api_rethresholding_tiles_and_exports():
    with TestClient(app) as client:
        h = client.get("/api/health")
        assert h.status_code == 200
        assert h.json()["ready"] is True

        cfg = client.get("/api/config")
        assert cfg.status_code == 200
        cfg_data = cfg.json()
        assert cfg_data["app_title"] == "Construction Change Review Queue"
        assert "sen2sr_2_5m" in cfg_data["imagery_modes"]

        # Verify live changeable threshold genuinely changes segmentation results
        r_low = client.post(
            "/api/analyze",
            json={"model_mode": "hybrid", "prob_threshold": 0.30, "soil_suppression": 0.50, "mmu_m2": 1000, "include_geojson": False},
        )
        r_high = client.post(
            "/api/analyze",
            json={"model_mode": "hybrid", "prob_threshold": 0.65, "soil_suppression": 0.50, "mmu_m2": 1000, "include_geojson": False},
        )
        assert r_low.status_code == 200 and r_high.status_code == 200
        d_low, d_high = r_low.json(), r_high.json()
        assert d_low["summary"]["candidate_change_total_area_m2"] > d_high["summary"]["candidate_change_total_area_m2"]
        assert d_low["summary"]["diag_total"] == 26
        assert d_high["summary"]["diag_total"] == 26
        assert len(d_low["histogram"]) == 32

        # Verify no prohibited words in API JSON response
        payload_lower = json.dumps(d_low).lower()
        for term in PROHIBITED_TERMS:
            assert term not in payload_lower

        # Verify 2.5m ESA SEN2SR tile, 10m S2 tile, and live binary mask tile return valid PNGs
        # Tile covering central New Tashkent (lat=41.26, lon=69.48) at z=13 -> x=5676, y=3061
        for layer in ("sen2sr_2025_2_5m", "s2_2025_10m", "prob_heatmap", "binary_mask"):
            tr = client.get(f"/api/tiles/{layer}/13/5676/3061.png")
            assert tr.status_code == 200
            assert tr.headers["content-type"] == "image/png"
            assert tr.content[:8] == b"\x89PNG\r\n\x1a\n"

        # Verify dynamic export endpoints
        for artifact in ("review_queue.csv", "summary_metrics.csv", "validation_results.csv"):
            er = client.get(f"/api/export/{artifact}?prob_threshold=0.50&mmu_m2=1000")
            assert er.status_code == 200
            assert len(er.content) > 50

        # Verify display-only polygon smoothing NEVER alters metrics, site areas, or 26-point diagnostics
        r_raw = client.post(
            "/api/analyze",
            json={"model_mode": "hybrid", "prob_threshold": 0.55, "soil_suppression": 0.35, "mmu_m2": 1000, "include_geojson": True, "smooth_display": False},
        )
        r_smooth = client.post(
            "/api/analyze",
            json={"model_mode": "hybrid", "prob_threshold": 0.55, "soil_suppression": 0.35, "mmu_m2": 1000, "include_geojson": True, "smooth_display": True},
        )
        assert r_raw.status_code == 200 and r_smooth.status_code == 200
        assert r_raw.json()["summary"] == r_smooth.json()["summary"]
        assert r_raw.json()["validation_results"] == r_smooth.json()["validation_results"]
        assert len(r_raw.json()["geojson"]["features"]) == len(r_smooth.json()["geojson"]["features"])

        # Verify sub-meter Esri Wayback live capture-date metadata endpoint
        wb = client.get("/api/wayback/metadata?lat=41.2831&lon=69.4075")
        assert wb.status_code == 200
        wb_data = wb.json()
        assert wb_data["period_1"]["release_num"] == 34007
        assert wb_data["period_2"]["release_num"] == 10842
        assert "capture_date" in wb_data["period_1"] and "capture_date" in wb_data["period_2"]
