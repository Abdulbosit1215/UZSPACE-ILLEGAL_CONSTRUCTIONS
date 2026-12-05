"""OPTIONAL extension: download one cloud-free spring 2025 Sentinel-2 L2A scene and store its NDVI on the pack grid.

Why: winter wheat / orchards / pasture are green in April-May, whereas building sites, graded land and paved yards are not.
A field that was green in Aug 2023 and tan in Aug 2025 (crop rotation) is green again in spring; a construction site is not.

Run on a computer with internet access (NOT part of the data pack, so it is an optional documented extension):

    pip install pystac-client planetary-computer
    python -m backend.pipeline.fetch_spring_scene          # then re-run: python -m backend.pipeline.run_pipeline --skip-tune

Source: Copernicus Sentinel-2 L2A via Microsoft Planetary Computer STAC (same tile 42TWL as the pack).
Radiometry: Processing Baseline >= 04.00 scenes carry a +1000 offset, so reflectance = (DN - 1000) / 10000.
Output: cache/ndvi_spring.npy (float32, NaN where cloud/shadow/nodata) and cache/spring_scene.json (scene id + date).
"""

from __future__ import annotations

import json
import sys

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT

from backend.config.settings import get_paths

DATETIME = "2025-03-25/2025-05-25"
MAX_CLOUD = 30
BAD_SCL = {0, 1, 3, 8, 9, 10, 11}  # nodata, saturated, cloud shadow, clouds, cirrus, snow/ice


def main() -> None:
    try:
        import planetary_computer as pc
        from pystac_client import Client
    except ImportError:
        sys.exit("Install first: pip install pystac-client planetary-computer")

    paths = get_paths()
    cache = paths.cache_dir
    meta = json.loads((cache / "preprocess_meta.json").read_text(encoding="utf-8"))
    west, south, east, north = meta["bounds_wgs84"]

    catalog = Client.open("https://planetarycomputer.microsoft.com/api/stac/v1", modifier=pc.sign_inplace)
    items = list(catalog.search(collections=["sentinel-2-l2a"], bbox=[west, south, east, north], datetime=DATETIME,
                                query={"eo:cloud_cover": {"lt": MAX_CLOUD}, "s2:mgrs_tile": {"eq": "42TWL"}}).items())
    if not items:
        sys.exit("No spring scene found; widen DATETIME / MAX_CLOUD in this script.")
    # prefer lowest cloud cover, then latest date (more advanced crop phenology)
    items.sort(key=lambda i: (i.properties.get("eo:cloud_cover", 100), -i.datetime.timestamp()))
    item = items[0]
    print(f"Using {item.id} ({item.datetime.date()}, cloud {item.properties.get('eo:cloud_cover'):.1f}%)")

    ref = rasterio.open(paths.s2_p1_tif)
    dst = dict(crs=ref.crs, transform=ref.transform, width=ref.width, height=ref.height)
    offset = 1000.0 if float(item.properties.get("s2:processing_baseline", "05.00")) >= 4.0 else 0.0

    def read(asset: str, resampling=Resampling.bilinear) -> np.ndarray:
        with rasterio.open(item.assets[asset].href) as src, WarpedVRT(src, resampling=resampling, **dst) as vrt:
            return vrt.read(1).astype(np.float32)

    red = (read("B04") - offset) / 10000.0
    nir = (read("B08") - offset) / 10000.0
    scl = read("SCL", Resampling.nearest).astype(np.uint8)
    ndvi = (nir - red) / (nir + red + 1e-6)
    bad = np.isin(scl, list(BAD_SCL)) | (red <= -0.05) | (nir <= -0.05)
    ndvi = np.where(bad, np.nan, ndvi).astype(np.float32)
    np.save(cache / "ndvi_spring.npy", ndvi)
    (cache / "spring_scene.json").write_text(json.dumps({"scene_id": item.id, "date": str(item.datetime.date()),
                                                         "cloud_cover": item.properties.get("eo:cloud_cover")}, indent=2))
    print(f"Saved cache/ndvi_spring.npy (valid share {np.isfinite(ndvi).mean():.1%}). Now re-run the pipeline with --skip-tune.")


if __name__ == "__main__":
    main()
