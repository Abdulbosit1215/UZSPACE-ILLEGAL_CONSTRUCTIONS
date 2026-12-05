"""Slippy XYZ tile server (EPSG:3857 PNG tiles) for 10m Sentinel-2, 2.5m ESA SEN2SR,
live probability heatmaps, dynamic thresholded binary masks, and OSM context overlays.
"""

from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path

import geopandas as gpd
import mercantile
import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from rasterio.warp import reproject
from rasterio.crs import CRS

from backend.config.settings import AppPaths, PROJECTED_CRS
from backend.engine.segmenter import ChangeDetectionEngine, SegmentationParams

TILE_SIZE = 256
WEB_MERCATOR = CRS.from_epsg(3857)


def _transparent_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (TILE_SIZE, TILE_SIZE), (0, 0, 0, 0)).save(buf, format="PNG")
    return buf.getvalue()


EMPTY_TILE_PNG = _transparent_png()


def _array_to_png(rgba: np.ndarray) -> bytes:
    """Convert (4, H, W) uint8 array to PNG bytes."""
    img = Image.fromarray(np.moveaxis(rgba, 0, -1), mode="RGBA")
    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=1)
    return buf.getvalue()


def _prob_colormap_rgba(prob: np.ndarray, alpha_scale: float = 0.78) -> np.ndarray:
    """Map continuous [0, 1] probability array (H, W) into an amber-red-magenta RGBA heatmap."""
    p = np.clip(prob, 0.0, 1.0)
    # 4-stop perceptual plasma/amber ramp: transparent (<0.12) -> cyan/teal -> amber -> coral-red -> bright yellow
    r = np.zeros_like(p)
    g = np.zeros_like(p)
    b = np.zeros_like(p)
    a = np.zeros_like(p)

    m1 = (p >= 0.12) & (p < 0.35)
    t1 = (p[m1] - 0.12) / 0.23
    r[m1] = 20 + 40 * t1
    g[m1] = 160 + 50 * t1
    b[m1] = 200 - 40 * t1
    a[m1] = (0.20 + 0.35 * t1) * 255 * alpha_scale

    m2 = (p >= 0.35) & (p < 0.65)
    t2 = (p[m2] - 0.35) / 0.30
    r[m2] = 245
    g[m2] = 185 - 95 * t2
    b[m2] = 40 - 20 * t2
    a[m2] = (0.55 + 0.28 * t2) * 255 * alpha_scale

    m3 = p >= 0.65
    t3 = np.clip((p[m3] - 0.65) / 0.35, 0.0, 1.0)
    r[m3] = 255
    g[m3] = 75 + 165 * t3
    b[m3] = 25 + 65 * t3
    a[m3] = (0.83 + 0.17 * t3) * 255 * alpha_scale

    rgba = np.stack([r, g, b, a], axis=0).clip(0, 255).astype(np.uint8)
    return rgba


class TileRenderer:
    """Renders 256x256 PNG map tiles from cached GeoTIFF pyramids and live segmentation rasters."""

    def __init__(self, paths: AppPaths, engine: ChangeDetectionEngine) -> None:
        self.paths = paths
        self.engine = engine
        cache = paths.cache_dir
        self.geotiff_layers: dict[str, Path] = {
            "s2_2023_10m": cache / "s2_2023_10m_rgb.tif",
            "s2_2025_10m": cache / "s2_2025_10m_rgb.tif",
            "sen2sr_2023_2_5m": cache / "sen2sr_2023_2_5m_rgb.tif",
            "sen2sr_2025_2_5m": cache / "sen2sr_2025_2_5m_rgb.tif",
        }
        self._osm_context_tif = cache / "osm_context_rgba.tif"
        self._ensure_osm_context_raster()
        self.geotiff_layers["osm_context"] = self._osm_context_tif

        # Precompute WGS84 AOI bounding box for instant out-of-bounds tile rejection
        self._wgs_bbox = tuple(engine.meta["bounds_wgs84"])  # (minx, miny, maxx, maxy)
        self._src_crs = CRS.from_string(PROJECTED_CRS)

        # Lightweight cache for most recent live score & binary mask to avoid recomputing per tile
        self._cached_key: tuple | None = None
        self._cached_score: np.ndarray | None = None
        self._cached_binary: np.ndarray | None = None

    def _ensure_osm_context_raster(self) -> None:
        """Rasterize OSM roads (cyan) and buildings (slate-blue) once as a fast context overlay."""
        if self._osm_context_tif.exists():
            return
        h, w = self.engine.height, self.engine.width
        transform = self.engine.transform
        rgba = np.zeros((4, h, w), dtype=np.uint8)

        if self.paths.osm_buildings_gpkg.exists():
            bldg = gpd.read_file(self.paths.osm_buildings_gpkg)
            if str(bldg.crs) != PROJECTED_CRS:
                bldg = bldg.to_crs(PROJECTED_CRS)
            b_mask = rasterize(
                [(g, 1) for g in bldg.geometry if g is not None and not g.is_empty],
                out_shape=(h, w),
                transform=transform,
                fill=0,
                dtype="uint8",
                all_touched=True,
            ).astype(bool)
            rgba[0, b_mask] = 96
            rgba[1, b_mask] = 165
            rgba[2, b_mask] = 250
            rgba[3, b_mask] = 145

        if self.paths.osm_roads_gpkg.exists():
            roads = gpd.read_file(self.paths.osm_roads_gpkg)
            if str(roads.crs) != PROJECTED_CRS:
                roads = roads.to_crs(PROJECTED_CRS)
            r_mask = rasterize(
                [(g, 1) for g in roads.geometry if g is not None and not g.is_empty],
                out_shape=(h, w),
                transform=transform,
                fill=0,
                dtype="uint8",
                all_touched=True,
            ).astype(bool)
            rgba[0, r_mask] = 56
            rgba[1, r_mask] = 189
            rgba[2, r_mask] = 248
            rgba[3, r_mask] = 190

        profile = {
            "driver": "GTiff",
            "height": h,
            "width": w,
            "count": 4,
            "dtype": "uint8",
            "crs": PROJECTED_CRS,
            "transform": transform,
            "tiled": True,
            "blockxsize": 256,
            "blockysize": 256,
            "compress": "deflate",
        }
        with rasterio.open(self._osm_context_tif, "w", **profile) as dst:
            dst.write(rgba)
            dst.build_overviews([2, 4, 8, 16], Resampling.average)

    def _tile_intersects_aoi(self, z: int, x: int, y: int) -> bool:
        tb = mercantile.bounds(x, y, z)
        minx, miny, maxx, maxy = self._wgs_bbox
        return not (tb.east < minx or tb.west > maxx or tb.north < miny or tb.south > maxy)

    def _get_live_arrays(self, params: SegmentationParams) -> tuple[np.ndarray, np.ndarray]:
        key = (
            params.model_mode,
            round(params.prob_threshold, 4),
            round(params.soil_suppression, 4),
            round(params.field_penalty, 4),
            round(params.mmu_m2, 1),
            round(params.weight_btc, 4),
            round(params.weight_siamunet_sr, 4),
            round(params.weight_spectral, 4),
        )
        if self._cached_key != key:
            score, binary = self.engine.compute_binary_mask(params)
            self._cached_key = key
            self._cached_score = score
            self._cached_binary = binary
        assert self._cached_score is not None and self._cached_binary is not None
        return self._cached_score, self._cached_binary

    @lru_cache(maxsize=512)
    def _render_static_geotiff_tile(self, layer: str, z: int, x: int, y: int) -> bytes:
        tif_path = self.geotiff_layers[layer]
        if not tif_path.exists():
            return EMPTY_TILE_PNG
        xy_bounds = mercantile.xy_bounds(x, y, z)
        dst_transform = from_bounds(xy_bounds.left, xy_bounds.bottom, xy_bounds.right, xy_bounds.top, TILE_SIZE, TILE_SIZE)
        dst = np.zeros((4, TILE_SIZE, TILE_SIZE), dtype=np.uint8)
        with rasterio.open(tif_path) as src:
            for b in range(1, 5):
                reproject(
                    source=rasterio.band(src, b),
                    destination=dst[b - 1],
                    src_transform=src.transform,
                    src_crs=src.crs,
                    dst_transform=dst_transform,
                    dst_crs=WEB_MERCATOR,
                    resampling=Resampling.bilinear,
                )
        if not np.any(dst[3]):
            return EMPTY_TILE_PNG
        return _array_to_png(dst)

    def render_tile(self, layer: str, z: int, x: int, y: int, params: SegmentationParams | None = None) -> bytes:
        if z < 8 or z > 19 or not self._tile_intersects_aoi(z, x, y):
            return EMPTY_TILE_PNG

        if layer in self.geotiff_layers:
            return self._render_static_geotiff_tile(layer, z, x, y)

        if layer in ("prob_heatmap", "binary_mask"):
            eff_params = params or SegmentationParams()
            score, binary = self._get_live_arrays(eff_params)
            xy_bounds = mercantile.xy_bounds(x, y, z)
            dst_transform = from_bounds(
                xy_bounds.left, xy_bounds.bottom, xy_bounds.right, xy_bounds.top, TILE_SIZE, TILE_SIZE
            )
            if layer == "prob_heatmap":
                dst_score = np.zeros((TILE_SIZE, TILE_SIZE), dtype=np.float32)
                reproject(
                    source=score,
                    destination=dst_score,
                    src_transform=self.engine.transform,
                    src_crs=self._src_crs,
                    dst_transform=dst_transform,
                    dst_crs=WEB_MERCATOR,
                    resampling=Resampling.bilinear,
                )
                if float(dst_score.max()) < 0.12:
                    return EMPTY_TILE_PNG
                return _array_to_png(_prob_colormap_rgba(dst_score))
            else:
                dst_bin = np.zeros((TILE_SIZE, TILE_SIZE), dtype=np.uint8)
                reproject(
                    source=binary.astype(np.uint8),
                    destination=dst_bin,
                    src_transform=self.engine.transform,
                    src_crs=self._src_crs,
                    dst_transform=dst_transform,
                    dst_crs=WEB_MERCATOR,
                    resampling=Resampling.nearest,
                )
                if not np.any(dst_bin):
                    return EMPTY_TILE_PNG
                rgba = np.zeros((4, TILE_SIZE, TILE_SIZE), dtype=np.uint8)
                mask = dst_bin > 0
                rgba[0, mask] = 245
                rgba[1, mask] = 158
                rgba[2, mask] = 11
                rgba[3, mask] = 165
                return _array_to_png(rgba)

        return EMPTY_TILE_PNG
