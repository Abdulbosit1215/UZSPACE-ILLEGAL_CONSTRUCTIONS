"""Before|after Sentinel-2 thumbnails for the review cards (observed 10 m pixels only)."""

from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path

import numpy as np
import rasterio
from PIL import Image, ImageDraw
from rasterio.enums import Resampling
from rasterio.windows import from_bounds

MIN_SPAN_M = 500.0
PAD = 1.6


@lru_cache(maxsize=4)
def _open(path: str):
    return rasterio.open(path)


def _crop(src, bounds, size: int) -> Image.Image:
    win = from_bounds(*bounds, transform=src.transform)
    arr = src.read([1, 2, 3], window=win, boundless=True, fill_value=0, out_shape=(3, size, size),
                   resampling=Resampling.bilinear)
    return Image.fromarray(np.moveaxis(arr, 0, 2).astype(np.uint8))


def render_site_thumbnail(cache_dir: Path, geom, site_id: str, size: int = 260) -> bytes:
    s1 = _open(str(Path(cache_dir) / "s2_2023_10m_rgb.tif"))
    s2 = _open(str(Path(cache_dir) / "s2_2025_10m_rgb.tif"))
    x0, y0, x1, y1 = geom.bounds
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    span = max(max(x1 - x0, y1 - y0) * PAD, MIN_SPAN_M)
    b = (cx - span / 2, cy - span / 2, cx + span / 2, cy + span / 2)
    head = 16
    out = Image.new("RGB", (size * 2 + 4, size + head), (24, 24, 24))
    for k, src in enumerate((s1, s2)):
        im = _crop(src, b, size)
        if k == 1:
            d = ImageDraw.Draw(im)
            polys = geom.geoms if geom.geom_type == "MultiPolygon" else [geom]
            for p in polys:
                d.line([((x - b[0]) / span * size, (b[3] - y) / span * size) for x, y in p.exterior.coords],
                       fill=(255, 60, 60), width=2)
        out.paste(im, (k * (size + 4), head))
    d = ImageDraw.Draw(out)
    d.text((4, 2), f"{site_id}   2023-08-17 | 2025-08-16   Sentinel-2 10 m, {int(span)} m wide", fill=(235, 235, 235))
    buf = io.BytesIO()
    out.save(buf, format="PNG", optimize=True)
    return buf.getvalue()
