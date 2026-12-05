"""Tests for the field-likeness / tiering / sub-zone / triage-card upgrade."""

from __future__ import annotations

import numpy as np
import pandas as pd
import geopandas as gpd
from fastapi.testclient import TestClient

from backend.app import app
from backend.config.settings import get_paths
from backend.engine.segmenter import SegmentationParams, fuse_score
from backend.engine.site_features import TIER_A_MAX, TIER_C_MIN, ag_likelihood, priority_score, tier_of

TEMPLATE_COLS = ["site_id", "lat", "lon", "area_m2", "period_1", "period_2", "priority_rank", "priority_reason",
                 "status", "evidence_note", "change_type", "confidence", "sensors_used"]


def test_template_columns_come_first_and_extras_follow():
    q = pd.read_csv(get_paths().outputs_dir / "review_queue.csv")
    assert list(q.columns[: len(TEMPLATE_COLS)]) == TEMPLATE_COLS
    assert {"review_tier", "ag_likelihood", "n_subzones"}.issubset(q.columns)
    assert set(q["review_tier"]).issubset({"A", "B", "C"})
    assert (q["status"] == "requires_review").all()          # triage never touches `status`
    assert "triage" not in q.columns


def test_ag_likelihood_separates_stubble_from_built_surface():
    stubble = ag_likelihood(ndti=0.14, red=0.34, tex=0.012, ndvi1=0.6, ndvi2=0.15, bright2=0.22)
    built = ag_likelihood(ndti=0.00, red=0.10, tex=0.040, ndvi1=0.6, ndvi2=0.08, bright2=0.30)
    assert stubble >= TIER_C_MIN and tier_of(stubble) == "C"
    assert built < TIER_A_MAX and tier_of(built) == "A"


def test_spring_green_raises_field_likelihood_only_when_present():
    base = ag_likelihood(0.05, 0.2, 0.02, 0.5, 0.1, 0.2, spring_ndvi=None)
    green = ag_likelihood(0.05, 0.2, 0.02, 0.5, 0.1, 0.2, spring_ndvi=0.65)
    bare = ag_likelihood(0.05, 0.2, 0.02, 0.5, 0.1, 0.2, spring_ndvi=0.10)
    assert green > base and bare <= green


def test_priority_area_term_saturates():
    kw = dict(mean_score=0.8, ag=0.1, ctx=0.5, tex=0.02)
    p_10ha, p_700ha = priority_score(area_m2=1e5, **kw), priority_score(area_m2=7e6, **kw)
    assert p_700ha - p_10ha < 0.05, "mega-blobs must not dominate the queue through area alone"


def test_strong_spectral_passes_without_btc():
    shape = (4, 4)
    z, valid = np.zeros(shape, np.float32), np.ones(shape, bool)
    spec = np.full(shape, 0.9, np.float32)
    s = fuse_score(z, z, spec, z, z, valid, SegmentationParams())
    assert float(s.mean()) >= 0.60, "default threshold must admit strong spectral-only evidence"


def test_siamese_weight_zero_has_no_effect():
    rng = np.random.default_rng(0)
    a, b = rng.random((8, 8), dtype=np.float32), rng.random((8, 8), dtype=np.float32)
    z, valid = np.zeros((8, 8), np.float32), np.ones((8, 8), bool)
    s1 = fuse_score(a, b, a, z, z, valid, SegmentationParams(weight_siamunet_sr=0.0))
    s2 = fuse_score(a, 1 - b, a, z, z, valid, SegmentationParams(weight_siamunet_sr=0.0))
    assert np.allclose(s1, s2)


def test_review_zones_reference_real_sites_and_are_large_only():
    p = get_paths().outputs_dir / "review_zones.gpkg"
    assert p.exists()
    z = gpd.read_file(p)
    q = pd.read_csv(get_paths().outputs_dir / "review_queue.csv").set_index("site_id")
    assert set(z["site_id"]).issubset(q.index)
    assert (q.loc[sorted(set(z["site_id"])), "area_m2"] >= 200_000).all()
    assert (z["status"] == "requires_review").all()


def test_thumbnail_endpoint_returns_png_after_analyze():
    with TestClient(app) as c:
        assert c.get("/api/thumb/CHG-0001.png").status_code in (200, 404)  # 404 only before the first analyze
        assert c.post("/api/analyze", json={"include_geojson": False}).status_code == 200
        r = c.get("/api/thumb/CHG-0001.png")
        assert r.status_code == 200 and r.content[:8] == b"\x89PNG\r\n\x1a\n"
        assert c.get("/api/thumb/CHG-999999.png").status_code == 404


def test_api_defaults_match_defaults_json():
    with TestClient(app) as c:
        d = c.get("/api/config").json()["defaults"]
        a = c.post("/api/analyze", json={"include_geojson": False}).json()["params"]
        for k in ("prob_threshold", "soil_suppression", "field_penalty", "weight_btc", "weight_siamunet_sr", "weight_spectral"):
            assert abs(float(d[k]) - float(a[k])) < 1e-9, k


# ---- cadastre cross-check (optional layer) -------------------------------------------------------------------------
from backend.engine.site_features import cadastre_adjust_ag, cadastre_class, cadastre_term  # noqa: E402


def test_cadastre_class_thresholds():
    assert cadastre_class(0.6, 0.0, 0.0) == "registered_building"
    assert cadastre_class(0.1, 0.6, 0.0) == "registered_plot"
    assert cadastre_class(0.0, 0.0, 0.8) == "agricultural_parcel"
    assert cadastre_class(0.2, 0.1, 0.1) == "mixed"
    assert cadastre_class(0.0, 0.0, 0.05) == "no_parcel"


def test_cadastre_term_orders_context():
    assert cadastre_term(0.0, 0.0) == 1.0              # no registered context -> unchanged
    assert cadastre_term(1.0, 0.0) < 1.0               # registered building -> lower review priority
    assert cadastre_term(0.0, 1.0) == 0.0              # registered farmland -> lowest
    assert cadastre_term(1.0, 0.0) > cadastre_term(0.0, 1.0)


def test_cadastre_adjust_ag_never_forces_tier_c():
    assert cadastre_adjust_ag(0.1, 0.0, 0.0, 0.9) == 0.5          # A -> B
    assert cadastre_adjust_ag(0.1, 0.5, 0.0, 0.9) == 0.1          # building present: unchanged
    assert cadastre_adjust_ag(0.1, 0.0, 0.0, 0.1) == 0.1


def test_priority_score_without_cadastre_is_v2_and_cadastre_lowers_farmland():
    from backend.engine.site_features import priority_score
    base = priority_score(0.9, 50000.0, 0.1, 0.5, 0.02)
    assert priority_score(0.9, 50000.0, 0.1, 0.5, 0.02, None) == base
    assert priority_score(0.9, 50000.0, 0.1, 0.5, 0.02, 0.0) < priority_score(0.9, 50000.0, 0.1, 0.5, 0.02, 1.0)
