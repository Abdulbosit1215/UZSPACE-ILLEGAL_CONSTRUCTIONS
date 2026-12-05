"""Geospatial preprocessing and Sentinel-2B L2A multispectral feature extraction.

Strictly adheres to Uzspace Challenge 2 radiometric and spatial rules:
- Clips strictly inside 01_aoi/pilot_boundary.gpkg in EPSG:32642.
- Surface reflectance = DN / 10000.0 (ESA Processing Baseline >= 04.00 +1000 offset
  already subtracted in the data pack), NoData = 65535.
- Protects all band ratios against division by zero on zero-clipped dark pixels.
- Computes NDBI, BSI, NDVI, NDWI, visible brightness, CVA magnitude, SWIR imperviousness,
  agricultural/bare-soil false-positive suppression score, and distance to OSM roads.
- Renders 10 m true-color tiled GeoTIFFs with overviews for fast web map tile serving.
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from scipy.ndimage import distance_transform_edt

from backend.config.settings import (
    AppPaths,
    NODATA_UINT16,
    PROJECTED_CRS,
    REFLECTANCE_SCALE,
)

EPS = 1e-6
# Sentinel-2 L2A SCL classes considered valid surface observations
# Exclude: 0=NoData, 1=Saturated/defective, 3=CloudShadow, 8/9=Cloud, 10=ThinCirrus
VALID_SCL_CLASSES = (2, 4, 5, 6, 7, 11)


def _stretch_rgb_u8(r: np.ndarray, g: np.ndarray, b: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """Consistent fixed-gain Sentinel-2 true-color stretch (0.01..0.32 reflectance -> 0..255)."""
    rgb = np.stack([r, g, b], axis=0)
    stretched = np.clip((rgb - 0.015) / (0.315 - 0.015), 0.0, 1.0)
    # Gentle gamma for crisp urban contrast
    stretched = np.power(stretched, 0.88)
    out = np.round(stretched * 255.0).astype(np.uint8)
    out[:, ~valid] = 0
    return out


def _write_tiled_rgb_geotiff(
    out_path: Path,
    rgb_u8: np.ndarray,
    valid_mask: np.ndarray,
    transform,
    crs,
) -> None:
    """Write a 4-band RGBA tiled GeoTIFF with overview pyramids for instant map tile rendering."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    alpha = np.where(valid_mask, 255, 0).astype(np.uint8)
    rgba = np.concatenate([rgb_u8, alpha[None, :, :]], axis=0)
    profile = {
        "driver": "GTiff",
        "height": rgba.shape[1],
        "width": rgba.shape[2],
        "count": 4,
        "dtype": "uint8",
        "crs": crs,
        "transform": transform,
        "tiled": True,
        "blockxsize": 256,
        "blockysize": 256,
        "compress": "deflate",
        "photometric": "RGB",
    }
    with rasterio.open(out_path, "w", **profile) as dst:
        dst.write(rgba)
        dst.build_overviews([2, 4, 8, 16], Resampling.average)
        dst.update_tags(ns="rio_overview", resampling="average")


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))


def run_preprocessing(paths: AppPaths, force: bool = False) -> dict:
    """Extract AOI-clipped Sentinel-2 reflectance indices, context rasters, and 10m RGB pyramids."""
    cache = paths.cache_dir
    cache.mkdir(parents=True, exist_ok=True)
    meta_path = cache / "preprocess_meta.json"
    required_files = [
        meta_path,
        cache / "valid_mask.npy",
        cache / "spectral_score.npy",
        cache / "ag_soil_score.npy",
        cache / "delta_ndbi.npy",
        cache / "delta_bsi.npy",
        cache / "delta_ndvi.npy",
        cache / "delta_bright.npy",
        cache / "cva_mag.npy",
        cache / "ndvi_p1.npy",
        cache / "bright_p2.npy",
        cache / "dist_to_road_m.npy",
        cache / "s2_2023_10m_rgb.tif",
        cache / "s2_2025_10m_rgb.tif",
    ]
    if not force and all(p.exists() for p in required_files):
        print("[preprocess] Using cached preprocessing artifacts.")
        return json.loads(meta_path.read_text(encoding="utf-8"))

    print(f"[preprocess] Loading Sentinel-2B L2A pair from {paths.data_pack_dir}...")
    aoi_gdf = gpd.read_file(paths.aoi_gpkg)
    if str(aoi_gdf.crs) != PROJECTED_CRS:
        aoi_gdf = aoi_gdf.to_crs(PROJECTED_CRS)

    with rasterio.open(paths.s2_p1_tif) as src1, rasterio.open(paths.s2_p2_tif) as src2:
        assert src1.shape == src2.shape, f"Raster shape mismatch: {src1.shape} vs {src2.shape}"
        assert src1.transform == src2.transform, "Raster transform mismatch between Period 1 and Period 2"
        height, width = src1.shape
        transform = src1.transform
        crs = src1.crs
        bounds = src1.bounds
        p1_raw = src1.read()  # (6, H, W) uint16: B02, B03, B04, B08, B11, B12
        p2_raw = src2.read()

    with rasterio.open(paths.s2_p1_scl) as scl1_src, rasterio.open(paths.s2_p2_scl) as scl2_src:
        scl1 = scl1_src.read(1)
        scl2 = scl2_src.read(1)

    aoi_mask = rasterize(
        [(geom, 1) for geom in aoi_gdf.geometry if geom is not None and not geom.is_empty],
        out_shape=(height, width),
        transform=transform,
        fill=0,
        dtype="uint8",
    ).astype(bool)

    nodata_ok = np.all(p1_raw != NODATA_UINT16, axis=0) & np.all(p2_raw != NODATA_UINT16, axis=0)
    scl_ok = np.isin(scl1, VALID_SCL_CLASSES) & np.isin(scl2, VALID_SCL_CLASSES)
    valid_mask = aoi_mask & nodata_ok & scl_ok
    valid_pct = float(valid_mask.sum() / max(int(aoi_mask.sum()), 1) * 100.0)
    print(f"[preprocess] Grid {width}x{height} ({crs}), AOI pixels={int(aoi_mask.sum()):,}, valid overlap={valid_pct:.2f}%")

    # Reflectance scaling: DN / 10000.0 (offset already subtracted per pack README)
    p1 = np.where(p1_raw == NODATA_UINT16, 0.0, p1_raw.astype(np.float32) / REFLECTANCE_SCALE)
    p2 = np.where(p2_raw == NODATA_UINT16, 0.0, p2_raw.astype(np.float32) / REFLECTANCE_SCALE)
    p1 = np.clip(p1, 0.0, 1.5)
    p2 = np.clip(p2, 0.0, 1.5)

    # Unpack bands: B02(0), B03(1), B04(2), B08(3), B11(4), B12(5)
    b02_1, b03_1, b04_1, b08_1, b11_1, b12_1 = p1
    b02_2, b03_2, b04_2, b08_2, b11_2, b12_2 = p2

    # Save 10 m true-color tiled RGBA GeoTIFFs (Red=B04, Green=B03, Blue=B02)
    rgb1_u8 = _stretch_rgb_u8(b04_1, b03_1, b02_1, valid_mask)
    rgb2_u8 = _stretch_rgb_u8(b04_2, b03_2, b02_2, valid_mask)
    _write_tiled_rgb_geotiff(cache / "s2_2023_10m_rgb.tif", rgb1_u8, valid_mask, transform, crs)
    _write_tiled_rgb_geotiff(cache / "s2_2025_10m_rgb.tif", rgb2_u8, valid_mask, transform, crs)

    # Multispectral indices with epsilon guards against zero-clipped dark pixels
    ndvi_1 = (b08_1 - b04_1) / (b08_1 + b04_1 + EPS)
    ndvi_2 = (b08_2 - b04_2) / (b08_2 + b04_2 + EPS)
    ndbi_1 = (b11_1 - b08_1) / (b11_1 + b08_1 + EPS)
    ndbi_2 = (b11_2 - b08_2) / (b11_2 + b08_2 + EPS)
    bsi_1 = ((b11_1 + b04_1) - (b08_1 + b02_1)) / ((b11_1 + b04_1) + (b08_1 + b02_1) + EPS)
    bsi_2 = ((b11_2 + b04_2) - (b08_2 + b02_2)) / ((b11_2 + b04_2) + (b08_2 + b02_2) + EPS)
    ndwi_2 = (b03_2 - b08_2) / (b03_2 + b08_2 + EPS)

    bright_1 = (b02_1 + b03_1 + b04_1) / 3.0
    bright_2 = (b02_2 + b03_2 + b04_2) / 3.0

    delta_ndvi = (ndvi_2 - ndvi_1).astype(np.float32)
    delta_ndbi = (ndbi_2 - ndbi_1).astype(np.float32)
    delta_bsi = (bsi_2 - bsi_1).astype(np.float32)
    delta_bright = (bright_2 - bright_1).astype(np.float32)
    delta_blue = (b02_2 - b02_1).astype(np.float32)
    delta_swir2 = (b12_2 - b12_1).astype(np.float32)
    cva_mag = np.sqrt(np.sum((p2 - p1) ** 2, axis=0)).astype(np.float32)

    # Built-up / imperviousness vs plowed soil physical separation:
    # Concrete, metal roofing, gravel pads, and active graded construction have:
    # - strong positive brightness/albedo & blue-band jump OR strong CVA + NDBI/BU increase
    # - lower soil redness ratio (B04/B02) than dark reddish/brown plowed agricultural soil
    # - low post-change NDVI (not irrigated crops)
    bu_1 = ndbi_1 - ndvi_1
    bu_2 = ndbi_2 - ndvi_2
    delta_bu = (bu_2 - bu_1).astype(np.float32)

    # Impervious bright-surface & roofing signal (captures bright roofs even if NDBI is neutral)
    s_bright = _sigmoid((delta_bright - 0.034) / 0.020) * _sigmoid((bright_2 - 0.115) / 0.030)
    # Built-up transition signal (captures foundations, paved yards, roads, earthworks, and mixed urban-garden builds)
    s_bu = _sigmoid((delta_bu - 0.14) / 0.09) * _sigmoid((delta_bright - 0.015) / 0.015)
    # Multi-band spectral change magnitude (captures strong physical alteration across all 6 bands)
    s_cva = _sigmoid((cva_mag - 0.095) / 0.055)
    # Blue reflectance increase (concrete/roofing strongly elevates B02 vs soil)
    s_blue = _sigmoid((delta_blue - 0.022) / 0.018)
    # Post-change vegetation gate: suppress stable/growing vegetation, but allow strong vegetation-to-built transitions
    # (e.g., new building inside leafy residential plot where pixel-average NDVI drops sharply while NDBI rises)
    active_clearing_or_build = _sigmoid((-delta_ndvi - 0.14) / 0.05) * _sigmoid((delta_ndbi - 0.06) / 0.04)
    not_veg_p2 = np.maximum(_sigmoid((0.34 - ndvi_2) / 0.07), 0.92 * active_clearing_or_build)
    # Not water in Period 2
    not_water_p2 = _sigmoid((0.08 - ndwi_2) / 0.05)

    # Combine into continuous [0, 1] spectral construction-change score
    raw_spectral = (
        0.38 * np.maximum(s_bright, s_blue)
        + 0.34 * s_bu
        + 0.28 * s_cva
    ) * not_veg_p2 * not_water_p2

    # Boost pixels where both visible brightness AND multi-band CVA change coherently
    coherent_boost = 0.18 * np.maximum(s_bright, s_bu) * s_cva * not_veg_p2
    spectral_score = np.clip(raw_spectral + coherent_boost, 0.0, 1.0).astype(np.float32)
    spectral_score[~valid_mask] = 0.0

    # Agricultural / seasonal bare-soil / greening / shadow false-positive suppression score [0, 1]
    # 1) Crop greening: bare in 2023 -> vigorous vegetation in 2025
    fp_greening = _sigmoid((delta_ndvi - 0.08) / 0.04)
    # 2) Stable/unchanged dense vegetation in 2025 (not actively cleared into higher NDBI built-up)
    fp_veg_p2 = _sigmoid((ndvi_2 - 0.36) / 0.06) * (1.0 - 0.90 * active_clearing_or_build)
    # 3) Seasonal crop harvest / plowed dark bare soil:
    #    Strong NDVI drop from lush cropland into moderate/dark brownish soil
    #    (high soil redness B04-B02 relative to B02, low blue reflectance, modest brightness)
    soil_redness_p2 = (b04_2 - b02_2) / (b04_2 + b02_2 + EPS)
    fp_harvest_soil = (
        _sigmoid((ndvi_1 - 0.40) / 0.08)
        * _sigmoid((-delta_ndvi - 0.18) / 0.08)
        * _sigmoid((soil_redness_p2 - 0.38) / 0.08)
        * _sigmoid((0.145 - bright_2) / 0.025)
        * _sigmoid((0.12 - delta_ndbi) / 0.04)
    )
    # 4) Bare-to-bare soil moisture/tillage fluctuation (both dates already bare, modest brightness & blue)
    fp_tillage = (
        _sigmoid((0.20 - ndvi_1) / 0.05)
        * _sigmoid((0.20 - ndvi_2) / 0.05)
        * _sigmoid((bsi_2 - 0.08) / 0.06)
        * _sigmoid((0.032 - np.abs(delta_bright)) / 0.015)
        * _sigmoid((0.020 - delta_blue) / 0.012)
    )
    # 5) Dark shadow / darkening without bright structure
    fp_shadow = _sigmoid((0.070 - bright_2) / 0.02) * _sigmoid((-delta_bright - 0.02) / 0.02)

    ag_soil_score = np.clip(
        np.maximum.reduce([fp_greening, fp_veg_p2, 0.90 * fp_harvest_soil, 0.75 * fp_tillage, 0.85 * fp_shadow]),
        0.0,
        1.0,
    ).astype(np.float32)
    ag_soil_score[~valid_mask] = 1.0

    # Pre-rasterize distance to OSM roads (meters in EPSG:32642) for fast live prioritization
    print("[preprocess] Rasterizing OSM road distance surface (context layer)...")
    roads_gdf = gpd.read_file(paths.osm_roads_gpkg)
    if str(roads_gdf.crs) != PROJECTED_CRS:
        roads_gdf = roads_gdf.to_crs(PROJECTED_CRS)
    road_mask = rasterize(
        [(geom, 1) for geom in roads_gdf.geometry if geom is not None and not geom.is_empty],
        out_shape=(height, width),
        transform=transform,
        fill=0,
        dtype="uint8",
        all_touched=True,
    ).astype(bool)
    dist_to_road_m = (distance_transform_edt(~road_mask) * 10.0).astype(np.float32)

    # Persist cached feature rasters
    np.save(cache / "valid_mask.npy", valid_mask)
    np.save(cache / "spectral_score.npy", spectral_score)
    np.save(cache / "ag_soil_score.npy", ag_soil_score)
    np.save(cache / "delta_ndbi.npy", delta_ndbi)
    np.save(cache / "delta_bsi.npy", delta_bsi)
    np.save(cache / "delta_ndvi.npy", delta_ndvi)
    np.save(cache / "delta_bright.npy", delta_bright)
    np.save(cache / "cva_mag.npy", cva_mag)
    np.save(cache / "ndvi_p1.npy", ndvi_1.astype(np.float32))
    np.save(cache / "bright_p2.npy", bright_2.astype(np.float32))
    np.save(cache / "dist_to_road_m.npy", dist_to_road_m)

    # WGS84 bounds for frontend map initialization
    aoi_wgs84 = aoi_gdf.to_crs("EPSG:4326")
    wgs_bounds = [float(v) for v in aoi_wgs84.total_bounds]  # [minx, miny, maxx, maxy]

    meta = {
        "width": width,
        "height": height,
        "crs": str(crs),
        "transform": list(transform)[:6],
        "bounds_epsg32642": [float(bounds.left), float(bounds.bottom), float(bounds.right), float(bounds.top)],
        "bounds_wgs84": wgs_bounds,
        "aoi_area_km2": float(aoi_gdf.geometry.area.sum() / 1e6),
        "valid_pixels": int(valid_mask.sum()),
        "aoi_pixels": int(aoi_mask.sum()),
        "valid_overlap_pct": round(valid_pct, 3),
        "pixel_size_m": 10.0,
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("[preprocess] Preprocessing cache written successfully.")
    return meta
