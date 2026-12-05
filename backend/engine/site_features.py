"""Site-level scoring helpers: agriculture likelihood, review tiers, transparent priority score, reasons, sub-zones.

Everything here is physical-signal based and explainable; nothing assesses legality or permission.
Constants are documented in README ("Where each constant comes from").
"""

from __future__ import annotations

import math

import geopandas as gpd
import numpy as np
from rasterio.features import shapes
from rasterio.transform import Affine
from rasterio.windows import Window, transform as window_transform
from scipy import ndimage
from shapely.geometry import shape

from backend.pipeline.extra_features import FIELD_PARAMS

TIER_ORDER = {"A": 0, "B": 1, "C": 2}
TIER_A_MAX = 0.40   # ag_likelihood below this: non-field signature -> review first
TIER_C_MIN = 0.60   # ag_likelihood at/above this: probable harvest/fallow/plowed field -> review last
SUBZONE_MIN_SITE_M2 = 200_000.0   # 20 ha: larger sites get review sub-zones
SUBZONE_SPACING_PX = 20           # ~200 m between sub-zone seeds


def _sig(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-max(min(x, 20.0), -20.0)))


def ag_likelihood(ndti: float, red: float, tex: float, ndvi1: float, ndvi2: float, bright2: float,
                  spring_ndvi: float | None = None) -> float:
    """Site-level probability-like score that the change is a harvested / fallow / plowed crop field (0..1)."""
    p = FIELD_PARAMS
    prior = _sig((ndvi1 - 0.40) / 0.10)
    stub = _sig((ndti - p["ndti_centre"]) / 0.025) * _sig((red - p["red_centre"]) / 0.03)
    dark = _sig((p["dark_bright_centre"] - bright2) / 0.012) * _sig((ndvi1 - 0.5) / 0.1) * _sig((0.30 - ndvi2) / 0.08)
    hom = _sig((p["tex_centre"] - tex) / p["tex_scale"])
    ag = max(stub * (0.7 + 0.3 * prior), dark) * (0.6 + 0.4 * hom)
    if spring_ndvi is not None and math.isfinite(spring_ndvi):
        ag = max(ag, _sig((spring_ndvi - p["spring_ndvi_centre"]) / p["spring_ndvi_scale"]) * (0.5 + 0.5 * prior))
    return float(min(max(ag, 0.0), 1.0))


def tier_of(ag: float) -> str:
    return "A" if ag < TIER_A_MAX else ("C" if ag >= TIER_C_MIN else "B")


def cadastre_class(built: float, land: float, agr: float) -> str:
    """Site-level cadastre context from the share of the footprint inside each parcel group."""
    if built >= 0.5:
        return "registered_building"
    if land >= 0.5:
        return "registered_plot"
    if agr >= 0.5:
        return "agricultural_parcel"
    if built + land + agr >= 0.3:
        return "mixed"
    return "no_parcel"


def cadastre_adjust_ag(ag: float, built: float, land: float, agr: float) -> float:
    """Registered agricultural parcel with no building record -> more likely a field (hand-set floor 0.50: tier A -> B;
    never to C on cadastre alone, because building on farmland is itself a review target)."""
    if agr >= 0.5 and built < 0.2:
        return max(ag, 0.50)
    return ag


def cadastre_term(built: float, agr: float) -> float:
    """0..1: 1 = no registered context, 0.6 = registered building, 0 = registered agricultural parcel."""
    return (1.0 - min(1.0, agr)) * (1.0 - 0.4 * min(1.0, built))


def priority_score(mean_score: float, area_m2: float, ag: float, ctx: float, tex: float,
                   cad: float | None = None) -> float:
    """0..1 review priority. Without cadastre (v2): evidence .30, size (saturating ~10 ha) .20, non-field .25,
    OSM adjacency .15 (context only), texture .10. With cadastre (v3): .27 / .18 / .20 / .13 / .07 plus cadastre term .15.
    All weights hand-set; none fitted on the 26 validation points."""
    size = min(1.0, math.log10(1.0 + (area_m2 / 1e4) * 10.0) / 2.0)
    het = _sig((tex - 0.012) / 0.006)
    if cad is None:
        return 0.30 * mean_score + 0.20 * size + 0.25 * (1.0 - ag) + 0.15 * ctx + 0.10 * het
    return 0.27 * mean_score + 0.18 * size + 0.20 * (1.0 - ag) + 0.13 * ctx + 0.07 * het + 0.15 * cad


def build_site_texts(rank: int, r: dict) -> tuple[str, str, str]:
    """Return (priority_reason, evidence_note, confidence) specific to this site."""
    ha = r["area_m2"] / 1e4
    tier = r["review_tier"]
    parts = [f"{ha:.1f} ha ({int(round(r['area_m2'])):,} m2)" if ha >= 1 else f"{int(round(r['area_m2'])):,} m2"]
    near = r["near_ctx_frac"]
    if near >= 0.5:
        parts.append(f"{int(round(near * 100))}% of the footprint is within 100 m of mapped OSM buildings/roads (context only)")
    elif near < 0.1:
        parts.append("no mapped OSM buildings/roads within 100 m (isolated; OSM is incomplete)")
    ndti, red = r["mean_ndti"], r["mean_red"]
    if tier == "A":
        parts.append(f"non-field signature (NDTI {ndti:+.2f}, soil redness {red:.2f}; harvested fields are typically >0.10 and >0.30)")
    elif tier == "B":
        parts.append(f"mixed signature (NDTI {ndti:+.2f}, redness {red:.2f}): could be bare ground or stubble")
    else:
        parts.append(f"field-like signature (NDTI {ndti:+.2f}, redness {red:.2f}): probable harvest/fallow/plowing")
    if r["mean_tex"] >= 0.016:
        parts.append(f"heterogeneous 2025 texture (std {r['mean_tex']:.3f}) as seen on building or earthwork sites")
    sp = r.get("spring_ndvi")
    if sp is not None and math.isfinite(sp):
        parts.append(f"spring-2025 NDVI {sp:.2f} ({'green in spring: cropland likely' if sp >= 0.40 else 'not green in spring'})")
    parts.append(f"BTC {r['mean_btc']:.2f}, spectral {r['mean_spectral']:.2f}")
    reason = f"Rank #{rank} (tier {tier}, {r['change_type'].replace('_', ' ')}): " + "; ".join(parts)

    caveat = ""
    if r["delta_bright"] < -0.02:
        caveat = " Caveat: net darkening; check demolition, shadow or regrading."
    elif tier == "C":
        caveat = " Caveat: crop-rotation / harvest false positive is likely; confirm on high-resolution imagery before dispatch."
    elif r["change_type"] == "earthworks" and r["delta_bsi"] > 0.12:
        caveat = " Caveat: strong bare-soil rise; separate construction grading from cleared or fallow land."
    elif r["area_m2"] < 5000:
        caveat = " Caveat: small site near the 10 m resolution limit; edge or mixed-pixel effects are possible."
    cc = r.get("cad_class")
    if cc:
        phr = {
            "registered_building": "footprint lies on a registered building parcel (registered by Dec 2026; legal status at construction time not established)",
            "registered_plot": "footprint lies on a registered plot with no building record",
            "agricultural_parcel": "footprint lies on a registered agricultural parcel with no building record (field-like unless imagery shows structures)",
            "mixed": "footprint straddles registered parcels",
            "no_parcel": "no registered parcel under the footprint",
        }[cc]
        caveat = f" Cadastre (Dec 2026 snapshot): {phr}." + caveat
    zones = r.get("n_subzones", 0)
    zone_txt = f" Large site: split into {zones} review sub-zones." if zones and zones > 1 else ""
    evidence = (
        f"Fused score={r['mean_prob']:.2f} (BTC={r['mean_btc']:.2f}, spectral={r['mean_spectral']:.2f}); "
        f"dNDVI={r['delta_ndvi']:+.3f}, dNDBI={r['delta_ndbi']:+.3f}, dBright={r['delta_bright']:+.3f}; "
        f"agriculture-likelihood={r['ag_likelihood']:.2f} (tier {tier}).{caveat}{zone_txt} Physical change only; not a legal finding."
    )
    if tier == "A" and r["mean_prob"] >= 0.60:
        conf = "high"
    elif tier in ("A", "B") and r["mean_prob"] >= 0.50:
        conf = "medium"
    else:
        conf = "uncertain"
    return reason, evidence, conf


def build_subzones(kept_labels: np.ndarray, site_cids: list[int], site_ids: list[str], site_areas: list[float],
                   transform: Affine, score: np.ndarray, field_pixel: np.ndarray, to_wgs84,
                   crs: str) -> gpd.GeoDataFrame:
    """Split large 8-connected sites into review sub-zones (watershed on the distance transform).

    The official site (candidate_sites.gpkg) is NOT changed; sub-zones are an extra review layer.
    """
    from skimage.feature import peak_local_max
    from skimage.segmentation import watershed

    objs = ndimage.find_objects(kept_labels)
    rows, geoms = [], []
    for cid, sid, area in zip(site_cids, site_ids, site_areas):
        if area < SUBZONE_MIN_SITE_M2:
            continue
        sl = objs[cid - 1]
        if sl is None:
            continue
        mask = np.pad(kept_labels[sl] == cid, 1)
        dist = ndimage.distance_transform_edt(mask)
        peaks = peak_local_max(dist, min_distance=SUBZONE_SPACING_PX, labels=mask.astype(int), exclude_border=False, num_peaks=60)
        if len(peaks) < 2:
            continue
        markers = np.zeros(mask.shape, dtype=np.int32)
        for k, (r, c) in enumerate(peaks, start=1):
            markers[r, c] = k
        zones = watershed(-dist, markers, mask=mask)[1:-1, 1:-1]
        row0, col0 = sl[0].start, sl[1].start
        win_t = window_transform(Window(col0, row0, zones.shape[1], zones.shape[0]), transform)
        sc = score[sl]
        fp = field_pixel[sl]
        polys: dict[int, list] = {}
        for g, v in shapes(zones.astype(np.int32), mask=zones > 0, connectivity=8, transform=win_t):
            polys.setdefault(int(v), []).append(shape(g))
        order = sorted(polys, key=lambda z: -sum(p.area for p in polys[z]))
        for zi, z in enumerate(order, start=1):
            geom = polys[z][0] if len(polys[z]) == 1 else gpd.GeoSeries(polys[z]).union_all()
            if geom.area < 1000.0:
                continue
            m = zones == z
            rp = geom.representative_point()
            lon, lat = to_wgs84.transform(rp.x, rp.y)
            rows.append({"zone_id": f"{sid}-Z{zi:02d}", "site_id": sid, "area_m2": round(float(geom.area), 1),
                         "mean_score": round(float(sc[m].mean()), 3), "mean_field_pixel": round(float(fp[m].mean()), 3),
                         "lat": round(float(lat), 6), "lon": round(float(lon), 6), "status": "requires_review"})
            geoms.append(geom)
    if not rows:
        return gpd.GeoDataFrame(columns=["zone_id", "site_id", "area_m2", "geometry"], geometry="geometry", crs=crs)
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=crs)
