"""Rasterise the AOI cadastre subset (cache/cadastre_aoi.gpkg) onto the Sentinel-2 10 m grid.

Outputs (cache/):
  cad_built.npy  uint8  1 = inside a registered building parcel (house / non-residential)
  cad_land.npy   uint8  1 = inside a registered plot without a building record
  cad_agr.npy    uint8  1 = inside an agricultural-purpose parcel (farm, dehkan, enterprise, reserve)
  cad_cat.npy    uint8  land-fund category of the built/land parcel: 1 settlement, 2 agricultural-purpose,
                        3 industrial/transport, 4 state reserve, 5 other
  cadastre_meta.json    provenance + counts

The cadastre is a Dec-2026 snapshot, i.e. LATER than the 2025-08-16 image. A registered building therefore means
"a parcel with a building was registered by Dec 2026", not "legal at the time of construction".
"""
from __future__ import annotations

import json

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import rasterize

from backend.config.settings import AppPaths

CAT_CODES = {"aholi": 1, "qishloq": 2, "sanoat": 3, "zaxira": 4}


def _cat_code(s) -> int:
    first = str(s or "").strip().lower().split(" ")[0]
    return CAT_CODES.get(first, 5)


def run_cadastre_rasters(paths: AppPaths, force: bool = False) -> dict | None:
    cache = paths.cache_dir
    src_gpkg = cache / "cadastre_aoi.gpkg"
    meta_path = cache / "cadastre_meta.json"
    if not src_gpkg.exists():
        print("[cadastre] cache/cadastre_aoi.gpkg not found: cadastre cross-check disabled (optional layer).")
        return None
    outs = [cache / n for n in ("cad_built.npy", "cad_land.npy", "cad_agr.npy", "cad_cat.npy")]
    if not force and meta_path.exists() and all(o.exists() for o in outs) \
            and meta_path.stat().st_mtime >= src_gpkg.stat().st_mtime:
        print("[cadastre] Using cached cadastre rasters.")
        return json.loads(meta_path.read_text(encoding="utf-8"))

    print("[cadastre] Rasterising cadastre parcels onto the 10 m grid...")
    gdf = gpd.read_file(src_gpkg)
    with rasterio.open(paths.s2_p1_tif) as src:
        transform, shape = src.transform, (src.height, src.width)

    def ras(sub, codes=None):
        vals = codes if codes is not None else [1] * len(sub)
        items = [(g, v) for g, v in zip(sub.geometry, vals) if g is not None and not g.is_empty]
        return rasterize(items, out_shape=shape, transform=transform, fill=0, dtype="uint8")

    built = ras(gdf[gdf.cad_group == "built"])
    land = ras(gdf[gdf.cad_group == "land"])
    agr = ras(gdf[gdf.cad_group == "agr"])
    cat = np.zeros(shape, dtype="uint8")
    for g in ("land", "built"):  # built drawn last so it wins on overlaps
        sub = gdf[gdf.cad_group == g]
        layer = ras(sub, sub["category"].map(_cat_code).astype(int).tolist())
        cat = np.where(layer > 0, layer, cat).astype("uint8")

    np.save(cache / "cad_built.npy", built)
    np.save(cache / "cad_land.npy", land)
    np.save(cache / "cad_agr.npy", agr)
    np.save(cache / "cad_cat.npy", cat)
    valid = np.load(cache / "valid_mask.npy")
    meta = {
        "source": "National UZKAD cadastre (db.ngis.uz ArcGIS REST, UZKAD folder), downloaded 2026-12-05; AOI subset",
        "parcels": {g: int((gdf.cad_group == g).sum()) for g in ("built", "land", "agr")},
        "share_of_aoi_pixels": {k: round(float(v[valid].mean()), 4) for k, v in
                                (("built", built), ("land", land), ("agr", agr))},
        "snapshot_after_imagery": True,
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[cadastre] done: {meta['parcels']}, AOI share {meta['share_of_aoi_pixels']}")
    return meta
