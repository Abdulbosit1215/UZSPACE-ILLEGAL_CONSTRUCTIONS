"""Centralized configuration and path resolution for Construction Change Review Queue."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA_PACK = Path(
    r"C:\Users\Abdulbosit\Downloads\uzspace_ch2_new_tashkent_pack\uzspace_ch2_new_tashkent_pack"
)
DEFAULTS_JSON_PATH = Path(__file__).resolve().parent / "defaults.json"

PERIOD_1_DATE = "2023-08-17"
PERIOD_2_DATE = "2025-08-16"
PROJECTED_CRS = "EPSG:32642"
GEOGRAPHIC_CRS = "EPSG:4326"
NODATA_UINT16 = 65535
REFLECTANCE_SCALE = 10000.0
DEFAULT_MMU_M2 = 1000.0
VALIDATION_MATCH_TOLERANCE_M = 10.0

# Free public Esri World Imagery Wayback sub-meter releases verified over New Tashkent
# Capture dates verified directly via Esri World_Imagery_Metadata identify API across all 5 AOI regions
ESRI_WAYBACK_RELEASES = {
    "period_1": {
        "release_num": 34007,
        "release_date": "2025-02-27",
        "verified_capture_range": "2023-03 to 2023-10 (0.31 m - 0.50 m)",
        "default_resolution_m": 0.31,
        "title": "World Imagery Sub-Meter (~2023 Capture, Release 34007)",
        "tile_url": "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/34007/{z}/{y}/{x}",
        "metadata_url": "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2025_r02/MapServer",
    },
    "period_2": {
        "release_num": 10842,
        "release_date": "2026-05-28",
        "verified_capture_range": "2025-09 to 2025-11 (0.34 m - 0.50 m)",
        "default_resolution_m": 0.50,
        "title": "World Imagery Sub-Meter (~2025 Capture, Release 10842)",
        "tile_url": "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/10842/{z}/{y}/{x}",
        "metadata_url": "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2026_r05/MapServer",
    },
    "period_2_spring": {
        "release_num": 13192,
        "release_date": "2025-12-18",
        "verified_capture_range": "2025-04 to 2025-05 (0.34 m - 0.50 m)",
        "default_resolution_m": 0.50,
        "title": "World Imagery Sub-Meter (Spring 2025, Release 13192)",
        "tile_url": "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/13192/{z}/{y}/{x}",
        "metadata_url": "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2025_r12/MapServer",
    },
}


@dataclass(frozen=True)
class AppPaths:
    project_root: Path
    data_pack_dir: Path
    cache_dir: Path
    weights_dir: Path
    outputs_dir: Path
    frontend_dist_dir: Path

    @property
    def aoi_gpkg(self) -> Path:
        return self.data_pack_dir / "01_aoi" / "pilot_boundary.gpkg"

    @property
    def aoi_geojson(self) -> Path:
        return self.data_pack_dir / "01_aoi" / "pilot_boundary.geojson"

    @property
    def s2_p1_tif(self) -> Path:
        return self.data_pack_dir / "02_sentinel2" / "s2_20230817_10m_6band.tif"

    @property
    def s2_p1_scl(self) -> Path:
        return self.data_pack_dir / "02_sentinel2" / "s2_20230817_scl.tif"

    @property
    def s2_p2_tif(self) -> Path:
        return self.data_pack_dir / "02_sentinel2" / "s2_20250816_10m_6band.tif"

    @property
    def s2_p2_scl(self) -> Path:
        return self.data_pack_dir / "02_sentinel2" / "s2_20250816_scl.tif"

    @property
    def osm_roads_gpkg(self) -> Path:
        return self.data_pack_dir / "03_context" / "osm_roads.gpkg"

    @property
    def osm_buildings_gpkg(self) -> Path:
        return self.data_pack_dir / "03_context" / "osm_buildings.gpkg"

    @property
    def dev_examples_gpkg(self) -> Path:
        return self.data_pack_dir / "04_validation" / "dev_examples.gpkg"

    @property
    def validation_csv(self) -> Path:
        return self.data_pack_dir / "04_validation" / "validation_points.csv"

    @property
    def validation_gpkg(self) -> Path:
        return self.data_pack_dir / "04_validation" / "validation_points.gpkg"

    @property
    def summary_template_csv(self) -> Path:
        return self.data_pack_dir / "05_templates" / "summary_metrics_template.csv"

    @property
    def review_queue_template_csv(self) -> Path:
        return self.data_pack_dir / "05_templates" / "review_queue_template.csv"


def _resolve_dir(env_key: str, default_rel: Path) -> Path:
    val = os.environ.get(env_key)
    if val:
        p = Path(val)
        return p if p.is_absolute() else (PROJECT_ROOT / p)
    return default_rel


def get_paths(data_pack_override: str | Path | None = None) -> AppPaths:
    data_dir = Path(data_pack_override) if data_pack_override else _resolve_dir("DATA_PACK_DIR", DEFAULT_DATA_PACK)
    return AppPaths(
        project_root=PROJECT_ROOT,
        data_pack_dir=data_dir,
        cache_dir=_resolve_dir("CACHE_DIR", PROJECT_ROOT / "cache"),
        weights_dir=_resolve_dir("WEIGHTS_DIR", PROJECT_ROOT / "weights"),
        outputs_dir=_resolve_dir("OUTPUTS_DIR", PROJECT_ROOT / "outputs"),
        frontend_dist_dir=PROJECT_ROOT / "frontend" / "dist",
    )


def load_tuned_defaults() -> dict:
    fallback = {
        "model_mode": "hybrid",
        "prob_threshold": 0.60,
        "soil_suppression": 0.35,
        "field_penalty": 0.15,
        "mmu_m2": DEFAULT_MMU_M2,
        "weight_btc": 0.50,
        "weight_siamunet_sr": 0.0,
        "weight_spectral": 0.50,
        "tuned_on": "04_validation/dev_examples.gpkg (8 development points only)",
    }
    if DEFAULTS_JSON_PATH.exists():
        try:
            loaded = json.loads(DEFAULTS_JSON_PATH.read_text(encoding="utf-8"))
            fallback.update(loaded)
        except Exception:
            pass
    return fallback
