"""Render before/after contact sheets (Sentinel-2 10 m, 2023 | 2025) for visual audit of candidate sites.

Usage:
  python tools/audit_sheets.py --sites CHG-0001 CHG-0002 ... --out audit/sheets_A [--per-sheet 6]
  python tools/audit_sheets.py --sample-csv audit/audit_sample_A.csv --out audit/sheets_A

Reads outputs/candidate_sites.gpkg and outputs/review_queue.csv by default (use --gpkg/--queue to override).
Red outline = candidate polygon (drawn on the 2025 panel only). Imagery = 10 m Copernicus Sentinel-2B L2A true colour.
"""
from __future__ import annotations

import argparse
import math
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from PIL import Image, ImageDraw
from rasterio.enums import Resampling
from rasterio.windows import from_bounds

ROOT = Path(__file__).resolve().parents[1]


def _crop(src, bounds, size):
    win = from_bounds(*bounds, transform=src.transform)
    arr = src.read([1, 2, 3], window=win, boundless=True, fill_value=0, out_shape=(3, size, size), resampling=Resampling.bilinear)
    return Image.fromarray(np.moveaxis(arr, 0, 2).astype(np.uint8))


def panel(geom, label, s1, s2, size=300, min_span=500.0):
    x0, y0, x1, y1 = geom.bounds
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    span = max(max(x1 - x0, y1 - y0) * 1.6, min_span)
    b = (cx - span / 2, cy - span / 2, cx + span / 2, cy + span / 2)
    ims = []
    for k, src in enumerate((s1, s2)):
        im = _crop(src, b, size)
        if k == 1:
            d = ImageDraw.Draw(im)
            for p in (geom.geoms if geom.geom_type == "MultiPolygon" else [geom]):
                d.line([((x - b[0]) / span * size, (b[3] - y) / span * size) for x, y in p.exterior.coords], fill=(255, 60, 60), width=1)
        ims.append(im)
    out = Image.new("RGB", (size * 2 + 4, size + 18), (20, 20, 20))
    out.paste(ims[0], (0, 18))
    out.paste(ims[1], (size + 4, 18))
    ImageDraw.Draw(out).text((3, 3), f"{label}  span {int(span)} m   2023 | 2025", fill=(255, 255, 255))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sites", nargs="*", default=[])
    ap.add_argument("--sample-csv", default=None)
    ap.add_argument("--gpkg", default=str(ROOT / "outputs" / "candidate_sites.gpkg"))
    ap.add_argument("--queue", default=str(ROOT / "outputs" / "review_queue.csv"))
    ap.add_argument("--cache", default=str(ROOT / "cache"))
    ap.add_argument("--out", required=True)
    ap.add_argument("--per-sheet", type=int, default=6)
    a = ap.parse_args()

    ids = list(a.sites)
    if a.sample_csv:
        ids += list(pd.read_csv(a.sample_csv)["site_id"])
    g = gpd.read_file(a.gpkg).set_index("site_id")
    q = pd.read_csv(a.queue).set_index("site_id")
    s1 = rasterio.open(Path(a.cache) / "s2_2023_10m_rgb.tif")
    s2 = rasterio.open(Path(a.cache) / "s2_2025_10m_rgb.tif")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    panels = []
    for sid in ids:
        r = q.loc[sid]
        panels.append(panel(g.loc[sid].geometry, f"{sid} rank {int(r.priority_rank)} {r.area_m2 / 1e4:.2f} ha", s1, s2))
    n = a.per_sheet
    for si in range(math.ceil(len(panels) / n)):
        chunk = panels[si * n:(si + 1) * n]
        w, h = chunk[0].size
        sheet = Image.new("RGB", (w * 2, h * math.ceil(len(chunk) / 2)), (0, 0, 0))
        for k, p in enumerate(chunk):
            sheet.paste(p, ((k % 2) * w, (k // 2) * h))
        sheet.save(out / f"sheet_{si + 1:02d}.png")
    print(f"wrote {math.ceil(len(panels) / n)} sheets to {out}")


if __name__ == "__main__":
    main()
