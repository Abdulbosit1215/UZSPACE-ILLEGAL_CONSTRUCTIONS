"""Second-generation false-positive features (agriculture vs. construction) and context rasters.

Why this exists
---------------
A two-date, same-season comparison cannot tell "crop standing in Aug 2023 -> harvested / fallow in Aug 2025"
from "vegetation cleared for construction" using brightness or NDBI alone. These rasters add the cues that
are available in the data pack (and one optional extra scene) to *rank down* field-like changes:

  ndti_p2     (B11-B12)/(B11+B12)   residue/stubble/dry-soil cue (high for harvested fields, low for graded/impervious ground)
  red_p2      (B04-B02)/(B04+B02)   soil "redness" (tan stubble/soil is redder than concrete or grey graded ground)
  tex_p2      3x3 local std of 2025 visible brightness (fields are homogeneous; building sites are heterogeneous)
  field_pixel pixel-level field-likeness in [0, 1] (see FIELD_PARAMS; every constant is documented in README)
  dist_to_building_m, ctx_adjacency   OSM context only (never evidence of change, only used to order the queue)
  ndvi_spring (OPTIONAL) April-May 2025 NDVI from fetch_spring_scene.py; cropland is green in spring, construction is not

None of the constants were fitted on the 26 validation points. They were set from the physics above and sanity-checked
on the 8 development points and on a visually labelled audit sample (audit/audit_labels_A.csv).
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import rasterize
from scipy import ndimage
from scipy.ndimage import distance_transform_edt

from backend.config.settings import AppPaths, NODATA_UINT16, PROJECTED_CRS, REFLECTANCE_SCALE

EPS = 1e-6

# Documented constants (centre, scale of a logistic) -- see README "Where each constant comes from"
FIELD_PARAMS = {
    "ndti_centre": 0.09,   # harvested/stubble fields: NDTI ~0.10-0.18 (audit sample); graded/impervious ground ~0.03-0.06
    "ndti_scale": 0.03,
    "red_centre": 0.28,    # tan stubble/soil redness 0.30-0.40; concrete/graded ground ~0.17-0.26
    "red_scale": 0.04,
    "prior_crop_ndvi": 0.45,  # Aug-2023 NDVI above this = irrigated crop in the first scene
    "dark_bright_centre": 0.165,  # dark/grey plowed or wet fields: brightness below this with crop prior
    "tex_centre": 0.022,   # homogeneity: 3x3 brightness std below this = field-like
    "tex_scale": 0.006,
    "spring_ndvi_centre": 0.40,  # optional spring scene: NDVI above this in Apr-May = winter crop / orchard / pasture
    "spring_ndvi_scale": 0.08,
}


def _sig(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))


def _smooth(a: np.ndarray, k: int = 3) -> np.ndarray:
    return ndimage.uniform_filter(a, k)


def _read_reflectance(path: Path) -> np.ndarray:
    with rasterio.open(path) as src:
        raw = src.read()
    out = np.where(raw == NODATA_UINT16, 0.0, raw.astype(np.float32) / REFLECTANCE_SCALE)
    return np.clip(out, 0.0, 1.5)


def compute_field_pixel(
    ndti2: np.ndarray, red2: np.ndarray, tex2: np.ndarray, ndvi1: np.ndarray, ndvi2: np.ndarray, bright2: np.ndarray,
    ndvi_spring: np.ndarray | None = None,
) -> np.ndarray:
    """Pixel-level field-likeness in [0,1]. High = looks like a harvested / fallow / plowed crop field."""
    p = FIELD_PARAMS
    ndti, red, tex = _smooth(ndti2), _smooth(red2), _smooth(tex2, 5)
    nd1, nd2, br = _smooth(ndvi1), _smooth(ndvi2), _smooth(bright2)
    f_prior = _sig((nd1 - p["prior_crop_ndvi"]) / 0.08)
    f_stub = _sig((ndti - p["ndti_centre"]) / p["ndti_scale"]) * _sig((red - p["red_centre"]) / p["red_scale"])
    f_dark = _sig((p["dark_bright_centre"] - br) / 0.015) * _sig((nd1 - 0.5) / 0.1) * _sig((0.30 - nd2) / 0.08)
    f_hom = _sig((p["tex_centre"] - tex) / p["tex_scale"])
    fp = np.maximum(f_stub * (0.6 + 0.4 * f_prior), f_dark) * (0.6 + 0.4 * f_hom)
    if ndvi_spring is not None:
        spring = np.where(np.isfinite(ndvi_spring), ndvi_spring, 0.0)
        f_spring = _sig((_smooth(spring) - p["spring_ndvi_centre"]) / p["spring_ndvi_scale"]) * np.isfinite(ndvi_spring)
        fp = np.maximum(fp, f_spring * (0.5 + 0.5 * f_prior))
    return np.clip(fp, 0.0, 1.0).astype(np.float32)


def run_extra_features(paths: AppPaths, force: bool = False) -> dict:
    cache = paths.cache_dir
    meta_path = cache / "extra_features_meta.json"
    spring_path = cache / "ndvi_spring.npy"
    have_spring = spring_path.exists()
    required = [cache / n for n in ("field_pixel.npy", "ndti_p2.npy", "red_p2.npy", "tex_p2.npy", "ndvi_p2.npy",
                                    "dist_to_building_m.npy", "ctx_adjacency.npy")]
    if not force and meta_path.exists() and all(p.exists() for p in required):
        prev = json.loads(meta_path.read_text(encoding="utf-8"))
        if prev.get("spring_used") == have_spring:
            print("[extra_features] Using cached extra features.")
            return prev

    print("[extra_features] Computing field-likeness features from the Sentinel-2 pair...")
    p1 = _read_reflectance(paths.s2_p1_tif)
    p2 = _read_reflectance(paths.s2_p2_tif)
    a2, a3, a4, a8, a11, a12 = p1
    b2, b3, b4, b8, b11, b12 = p2
    ndvi1 = (a8 - a4) / (a8 + a4 + EPS)
    ndvi2 = (b8 - b4) / (b8 + b4 + EPS)
    bright2 = (b2 + b3 + b4) / 3.0
    ndti2 = (b11 - b12) / (b11 + b12 + EPS)
    red2 = (b4 - b2) / (b4 + b2 + EPS)
    mu = ndimage.uniform_filter(bright2, 3)
    tex2 = np.sqrt(np.maximum(ndimage.uniform_filter(bright2 * bright2, 3) - mu * mu, 0.0)).astype(np.float32)

    ndvi_spring = np.load(spring_path) if have_spring else None
    if have_spring:
        print("[extra_features] Optional spring scene found: using it to separate cropland from construction.")
    field_pixel = compute_field_pixel(ndti2, red2, tex2, ndvi1, ndvi2, bright2, ndvi_spring)

    valid = np.load(cache / "valid_mask.npy")
    field_pixel[~valid] = 0.0
    np.save(cache / "field_pixel.npy", field_pixel)
    np.save(cache / "ndti_p2.npy", ndti2.astype(np.float32))
    np.save(cache / "red_p2.npy", red2.astype(np.float32))
    np.save(cache / "tex_p2.npy", tex2)
    np.save(cache / "ndvi_p2.npy", ndvi2.astype(np.float32))

    # OSM context rasters (context only, never evidence of change)
    with rasterio.open(paths.s2_p1_tif) as src:
        transform, shape = src.transform, (src.height, src.width)
    bld = gpd.read_file(paths.osm_buildings_gpkg)
    if str(bld.crs) != PROJECTED_CRS:
        bld = bld.to_crs(PROJECTED_CRS)
    bmask = rasterize([(g, 1) for g in bld.geometry if g is not None and not g.is_empty], out_shape=shape,
                      transform=transform, fill=0, dtype="uint8", all_touched=True).astype(bool)
    dist_b = (distance_transform_edt(~bmask) * 10.0).astype(np.float32)
    np.save(cache / "dist_to_building_m.npy", dist_b)
    dist_r = np.load(cache / "dist_to_road_m.npy")
    ctx = np.exp(-np.minimum(dist_b, dist_r) / 250.0).astype(np.float32)
    np.save(cache / "ctx_adjacency.npy", ctx)

    meta = {
        "spring_used": have_spring,
        "field_params": FIELD_PARAMS,
        "field_pixel_mean_valid": float(field_pixel[valid].mean()),
        "field_pixel_share_gt_0_5": float((field_pixel[valid] > 0.5).mean()),
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[extra_features] done: field_pixel mean={meta['field_pixel_mean_valid']:.3f}, spring_used={have_spring}")
    return meta
