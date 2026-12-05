"""Extract the New Tashkent AOI subset of the national UZKAD cadastre into one small GeoPackage.

The national GeoParquet files (1.3 GB) are NOT part of this repository. They were downloaded separately from the
public ArcGIS REST services of the national geoportal (https://db.ngis.uz/db/rest/services, UZKAD folder) in
December 2026. This script only needs `duckdb` (with its spatial extension); it never touches the network except
for DuckDB installing its spatial extension the first time.

Output: cache/cadastre_aoi.gpkg  (EPSG:32642, layer "cadastre")
Columns: cad_group (built | land | agr), kind, category, ftype, cadastral_number, area_sqm

  built : registered residential house / non-residential building parcels (property_kind private_house, nonresidential)
  land  : registered plots without a building record (land, land_nores, electronic land)
  agr   : agricultural-purpose parcels (farm, dehkan, enterprise, reserve ...)

Usage:
  python backend/pipeline/extract_cadastre_aoi.py --cadastre-dir <uzbekistan-cadastre-data> --meta cache/preprocess_meta.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cadastre-dir", required=True, help="folder that contains parquet/uzkad_*.parquet")
    ap.add_argument("--meta", default="cache/preprocess_meta.json")
    ap.add_argument("--out", default="cache/cadastre_aoi.gpkg")
    ap.add_argument("--pad-deg", type=float, default=0.002, help="bbox padding so parcels cut by the AOI edge are kept")
    a = ap.parse_args()

    import duckdb

    meta = json.loads(Path(a.meta).read_text(encoding="utf-8"))
    x0, y0, x1, y1 = meta["bounds_wgs84"]
    x0, y0, x1, y1 = x0 - a.pad_deg, y0 - a.pad_deg, x1 + a.pad_deg, y1 + a.pad_deg
    pq = Path(a.cadastre_dir) / "parquet"

    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial;")
    con.execute("SET geometry_always_xy = true;")
    where = f"bbox.xmin<={x1} AND bbox.xmax>={x0} AND bbox.ymin<={y1} AND bbox.ymax>={y0}"

    def sel(layer: str, group_sql: str) -> str:
        ftype = "land_fund_type_description" if layer == "agr" else "NULL"
        src = (pq / f"uzkad_{layer}.parquet").as_posix()
        return (
            f"SELECT {group_sql} AS cad_group, '{layer}' AS layer, property_kind AS kind, "
            f"land_fund_category_description AS category, {ftype} AS ftype, cadastral_number, area_sqm, "
            f"ST_Transform(geometry, 'EPSG:4326', 'EPSG:32642', always_xy := true) AS geom "
            f"FROM read_parquet('{src}') WHERE {where}"
        )

    built = "CASE WHEN property_kind IN ('prop_kind_private_house','prop_kind_nonresidential') THEN 'built' ELSE 'land' END"
    q = " UNION ALL ".join([sel("turar", built), sel("noturar", built), sel("agr", "'agr'")])

    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()
    con.execute(
        f"COPY ({q}) TO '{out.as_posix()}' WITH (FORMAT GDAL, DRIVER 'GPKG', SRS 'EPSG:32642', LAYER_NAME 'cadastre')"
    )
    n = con.execute(f"SELECT cad_group, count(*) FROM ({q}) GROUP BY 1 ORDER BY 1").fetchall()
    print("wrote", out, dict(n))


if __name__ == "__main__":
    main()

