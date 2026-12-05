import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';
import type {
  AnalyzeParams,
  AppConfig,
  CompareView,
  ImageryMode,
  ReviewSite,
  ValidationPointResult,
  WaybackPointMetadata,
} from '../types';
import { C, FONT_CODE } from '../brand';

interface SwipeMapProps {
  config: AppConfig;
  params: AnalyzeParams;
  geojson: GeoJSON.FeatureCollection | null;
  validationPoints: ValidationPointResult[];
  selectedSiteId: string | null;
  flyToTarget: { lat: number; lon: number; zoom?: number; seq: number } | null;
  imageryMode: ImageryMode;
  compareView: CompareView;
  onChangeCompareView: (view: CompareView) => void;
  waybackMeta: WaybackPointMetadata | null;
  showPolygons: boolean;
  showHeatmap: boolean;
  showBinaryMask: boolean;
  showValidation: boolean;
  showOsmContext: boolean;
  onSelectSite: (siteId: string) => void;
  onMapCenterChange?: (lat: number, lon: number) => void;
  /** Width in px covered by the floating left panel; the bottom bar centres on the rest of the map */
  leftInset?: number;
  /** Width in px covered by the right drawer */
  rightInset?: number;
}

const VALIDATION_COLORS: Record<ValidationPointResult['category'], string> = {
  'Supported detections': C.tierA,
  'False positives': C.danger,
  'Missed changes': C.review,
  'Correctly unchanged': C.info,
  'Uncertain cases': C.uncertain,
};

function buildLiveQuery(params: AnalyzeParams): string {
  const sp = new URLSearchParams({
    model_mode: params.model_mode,
    prob_threshold: params.prob_threshold.toFixed(3),
    soil_suppression: params.soil_suppression.toFixed(3),
    field_penalty: params.field_penalty.toFixed(3),
    mmu_m2: params.mmu_m2.toFixed(0),
    weight_btc: params.weight_btc.toFixed(3),
    weight_siamunet_sr: params.weight_siamunet_sr.toFixed(3),
    weight_spectral: params.weight_spectral.toFixed(3),
  });
  return sp.toString();
}

export const SwipeMap: React.FC<SwipeMapProps> = ({
  config,
  params,
  geojson,
  validationPoints,
  selectedSiteId,
  flyToTarget,
  imageryMode,
  compareView,
  onChangeCompareView,
  waybackMeta,
  showPolygons,
  showHeatmap,
  showBinaryMask,
  showValidation,
  showOsmContext,
  onSelectSite,
  onMapCenterChange,
  leftInset = 0,
  rightInset = 0,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const p1LayerRef = useRef<L.TileLayer | null>(null);
  const p2LayerRef = useRef<L.TileLayer | null>(null);
  const heatmapLayerRef = useRef<L.TileLayer | null>(null);
  const binaryLayerRef = useRef<L.TileLayer | null>(null);
  const osmLayerRef = useRef<L.TileLayer | null>(null);
  const polyLayerRef = useRef<L.GeoJSON | null>(null);
  const valLayerRef = useRef<L.LayerGroup | null>(null);

  const [swipePct, setSwipePct] = useState<number>(50);
  const draggingRef = useRef(false);
  const swipePctRef = useRef(swipePct);
  const compareViewRef = useRef(compareView);
  const centerCbRef = useRef(onMapCenterChange);
  swipePctRef.current = swipePct;
  compareViewRef.current = compareView;
  centerCbRef.current = onMapCenterChange;

  const updateClip = useCallback(() => {
    const map = mapRef.current;
    const p2 = p2LayerRef.current;
    const p1 = p1LayerRef.current;
    if (!map || !p2 || !p1) return;

    const p2El = p2.getContainer();
    const p1El = p1.getContainer();
    if (!p2El || !p1El) return;

    // Clip is always a rect() so a view change can animate it (see .cn-view-switching in index.css)
    const size = map.getSize();
    const nw = map.containerPointToLayerPoint([0, 0]);
    const se = map.containerPointToLayerPoint([size.x, size.y]);
    const rect = (left: number) => `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${left}px)`;
    p1El.style.opacity = '1';

    if (compareViewRef.current === 'p1') {
      // "After" wipes away to the right and fades out
      p2El.style.opacity = '0';
      p2El.style.clip = rect(se.x);
      return;
    }
    if (compareViewRef.current === 'p2') {
      // "After" wipes across to cover the whole map
      p2El.style.opacity = '1';
      p2El.style.clip = rect(nw.x);
      return;
    }

    p2El.style.opacity = '1';
    const splitX = Math.round((swipePctRef.current / 100) * size.x);
    const clipLeft = map.containerPointToLayerPoint([splitX, 0]).x;
    p2El.style.clip = rect(clipLeft);
  }, []);

  // Initialize Leaflet map once with zoom up to 19 for razor-sharp 0.31m sub-meter tiles
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const [minx, miny, maxx, maxy] = config.aoi_meta.bounds_wgs84;
    const centerLat = (miny + maxy) / 2;
    const centerLon = (minx + maxx) / 2;

    const map = L.map(containerRef.current, {
      center: [centerLat, centerLon],
      zoom: 12,
      minZoom: 10,
      maxZoom: 19,
      zoomControl: false,
      preferCanvas: true,
    });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.scale({ position: 'bottomright', imperial: false }).addTo(map);

    map.createPane('basemapPane').style.zIndex = '200';
    map.createPane('p1Pane').style.zIndex = '210';
    map.createPane('p2Pane').style.zIndex = '220';
    map.createPane('overlayRasterPane').style.zIndex = '260';
    map.createPane('osmPane').style.zIndex = '280';
    map.createPane('aoiPane').style.zIndex = '390';
    map.createPane('polygonPane').style.zIndex = '420';
    map.createPane('validationPane').style.zIndex = '460';

    // Clean dark gray canvas behind the AOI (no API key required)
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      {
        pane: 'basemapPane',
        maxZoom: 16,
        opacity: 0.9,
        attribution: '&copy; Esri &amp; Maxar | Copernicus Sentinel-2 | ESA OpenSR SEN2SR | &copy; OSM',
      }
    ).addTo(map);

    // AOI pilot boundary outline in the glint accent
    L.geoJSON(config.aoi_geojson, {
      pane: 'aoiPane',
      interactive: false,
      style: {
        color: C.glint,
        weight: 1.5,
        dashArray: '6 5',
        fillOpacity: 0,
      },
    }).addTo(map);

    map.fitBounds(
      [
        [miny, minx],
        [maxy, maxx],
      ],
      { padding: [28, 28] }
    );

    const handleMoveEnd = () => {
      const c = map.getCenter();
      centerCbRef.current?.(c.lat, c.lng);
    };

    map.on('move zoom viewreset resize', updateClip);
    // A pan or zoom during a view glide should not drag the clip behind it
    map.on('movestart zoomstart', () => rootRef.current?.classList.remove('cn-view-switching'));
    map.on('moveend', handleMoveEnd);
    mapRef.current = map;

    return () => {
      map.off('move zoom viewreset resize', updateClip);
      map.off('moveend', handleMoveEnd);
      map.remove();
      mapRef.current = null;
    };
  }, [config, updateClip]);

  // Swap Period 1 & Period 2 imagery layers whenever imageryMode changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (p1LayerRef.current) {
      map.removeLayer(p1LayerRef.current);
      p1LayerRef.current = null;
    }
    if (p2LayerRef.current) {
      map.removeLayer(p2LayerRef.current);
      p2LayerRef.current = null;
    }

    let url1 = '';
    let url2 = '';
    let maxNativeZoom = 17;
    if (imageryMode === 'esri_wayback') {
      url1 = config.imagery_modes.esri_wayback.releases.period_1.tile_url;
      url2 = config.imagery_modes.esri_wayback.releases.period_2.tile_url;
      maxNativeZoom = 19;
    } else if (imageryMode === 'sen2sr_2_5m') {
      url1 = '/api/tiles/sen2sr_2023_2_5m/{z}/{x}/{y}.png';
      url2 = '/api/tiles/sen2sr_2025_2_5m/{z}/{x}/{y}.png';
      maxNativeZoom = 17;
    } else {
      url1 = '/api/tiles/s2_2023_10m/{z}/{x}/{y}.png';
      url2 = '/api/tiles/s2_2025_10m/{z}/{x}/{y}.png';
      maxNativeZoom = 16;
    }

    const l1 = L.tileLayer(url1, { pane: 'p1Pane', maxZoom: 19, maxNativeZoom });
    const l2 = L.tileLayer(url2, { pane: 'p2Pane', maxZoom: 19, maxNativeZoom });
    l1.addTo(map);
    l2.addTo(map);
    p1LayerRef.current = l1;
    p2LayerRef.current = l2;
    updateClip();
  }, [config, imageryMode, updateClip]);

  // Animate the layer clip, opacity and divider only while the view mode changes or the arrows step the split,
  // so dragging the divider stays instant
  const rootRef = useRef<HTMLDivElement | null>(null);
  const glideTimerRef = useRef<number | undefined>(undefined);
  const glide = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    el.classList.add('cn-view-switching');
    window.clearTimeout(glideTimerRef.current);
    glideTimerRef.current = window.setTimeout(() => el.classList.remove('cn-view-switching'), 1000);
  }, []);
  useEffect(() => () => window.clearTimeout(glideTimerRef.current), []);

  // Map width, so the bottom bar only shifts right of the left panel when it fits there
  const [rootWidth, setRootWidth] = useState(0);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const attachRoot = useCallback((el: HTMLDivElement | null) => {
    rootRef.current = el;
    setRootEl(el);
  }, []);
  useEffect(() => {
    if (!rootEl) return;
    const ro = new ResizeObserver(([entry]) => setRootWidth(entry.contentRect.width));
    ro.observe(rootEl);
    return () => ro.disconnect();
  }, [rootEl]);
  // Bottom bar sits centred between the panels; if it cannot fit there, it ignores the left panel, then both
  const BAR_ROOM = 560;
  const [barLeft, barRight] =
    rootWidth - leftInset - rightInset >= BAR_ROOM
      ? [leftInset, rightInset]
      : rootWidth - rightInset >= BAR_ROOM
        ? [0, rightInset]
        : [0, 0];

  // Safety net: if the map element ever changes size, tell Leaflet so the clip and the divider stay aligned
  useEffect(() => {
    mapRef.current?.invalidateSize({ pan: false });
    updateClip();
  }, [rootWidth, updateClip]);
  const firstViewRef = useRef(true);
  useEffect(() => {
    if (firstViewRef.current) {
      firstViewRef.current = false;
      return;
    }
    glide();
  }, [compareView, glide]);

  // Keep clip synchronized with swipePct and compareView
  useEffect(() => {
    updateClip();
  }, [swipePct, compareView, updateClip]);

  // Keyboard support for accessible non-drag split-swipe stepping (Left / Right arrows when map/divider focused)
  const stepSwipe = useCallback((delta: number) => {
    glide();
    setSwipePct((prev) => Math.max(5, Math.min(95, prev + delta)));
  }, [glide]);

  // Live probability heatmap & dynamic binary segmentation mask layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const qs = buildLiveQuery(params);

    if (heatmapLayerRef.current) {
      map.removeLayer(heatmapLayerRef.current);
      heatmapLayerRef.current = null;
    }
    if (showHeatmap) {
      heatmapLayerRef.current = L.tileLayer(`/api/tiles/prob_heatmap/{z}/{x}/{y}.png?${qs}`, {
        pane: 'overlayRasterPane',
        maxZoom: 19,
        maxNativeZoom: 17,
        opacity: 0.78,
      }).addTo(map);
    }

    if (binaryLayerRef.current) {
      map.removeLayer(binaryLayerRef.current);
      binaryLayerRef.current = null;
    }
    if (showBinaryMask) {
      binaryLayerRef.current = L.tileLayer(`/api/tiles/binary_mask/{z}/{x}/{y}.png?${qs}`, {
        pane: 'overlayRasterPane',
        maxZoom: 19,
        maxNativeZoom: 17,
        opacity: 0.68,
      }).addTo(map);
    }
  }, [params, showHeatmap, showBinaryMask]);

  // OSM Roads & Buildings Context Layer (context only)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (osmLayerRef.current) {
      map.removeLayer(osmLayerRef.current);
      osmLayerRef.current = null;
    }
    if (showOsmContext) {
      osmLayerRef.current = L.tileLayer('/api/tiles/osm_context/{z}/{x}/{y}.png', {
        pane: 'osmPane',
        maxZoom: 19,
        maxNativeZoom: 17,
        opacity: 0.65,
      }).addTo(map);
    }
  }, [showOsmContext]);

  // Candidate site polygons (requires_review) — refined translucent fill so 0.31m roofs stay crisp
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (polyLayerRef.current) {
      map.removeLayer(polyLayerRef.current);
      polyLayerRef.current = null;
    }
    if (!showPolygons || !geojson) return;

    const layer = L.geoJSON(geojson, {
      pane: 'polygonPane',
      style: (feature) => {
        const props = feature?.properties as Partial<ReviewSite> | undefined;
        const isSel = props?.site_id === selectedSiteId;
        const isTop20 = (props?.priority_rank ?? 999) <= 20;
        return {
          color: isSel ? C.ink : isTop20 ? C.review : C.reviewDeep,
          weight: isSel ? 2.4 : isTop20 ? 1.8 : 1.2,
          fillColor: C.review,
          fillOpacity: isSel ? 0.22 : isTop20 ? 0.12 : 0.08,
        };
      },
      onEachFeature: (feature, lyr) => {
        const p = feature.properties as ReviewSite;
        lyr.on('click', () => onSelectSite(p.site_id));
        lyr.bindTooltip(
          `<div style="font-size:14px;line-height:1.4">
            <div style="font-weight:600;color:${C.ink}">${p.site_id} · Rank #${p.priority_rank}</div>
            <div style="font-family:${FONT_CODE};font-size:13px;color:${C.ink2}">
              ${Math.round(p.area_m2).toLocaleString()} m² · <span style="color:${C.review}">requires_review</span>
            </div>
          </div>`,
          { sticky: true, direction: 'top' }
        );
      },
    });
    layer.addTo(map);
    polyLayerRef.current = layer;
  }, [geojson, showPolygons, selectedSiteId, onSelectSite]);

  // Selected site: an extra SVG outline on top of the canvas polygons, so CSS can make it breathe (.cn-selected-path)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !geojson || !selectedSiteId || !showPolygons) return;
    const feature = geojson.features.find(
      (f) => (f.properties as Partial<ReviewSite> | null)?.site_id === selectedSiteId
    );
    if (!feature) return;
    const outline = L.geoJSON(feature, {
      pane: 'validationPane',
      interactive: false,
      renderer: L.svg({ pane: 'validationPane' }),
      className: 'cn-selected-path',
      style: { color: C.ink, weight: 2.4, fill: false },
      // Leaflet passes renderer through to each polygon; the typings just don't list it on GeoJSON options
    } as L.GeoJSONOptions).addTo(map);
    return () => {
      map.removeLayer(outline);
    };
  }, [geojson, selectedSiteId, showPolygons]);


  // 26 Validation diagnostic markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (valLayerRef.current) {
      map.removeLayer(valLayerRef.current);
      valLayerRef.current = null;
    }
    if (!showValidation || !validationPoints.length) return;

    const group = L.layerGroup();
    validationPoints.forEach((pt) => {
      const col = VALIDATION_COLORS[pt.category] ?? C.ink3;
      const marker = L.circleMarker([pt.lat, pt.lon], {
        pane: 'validationPane',
        radius: 5.5,
        color: C.void,
        weight: 2,
        fillColor: col,
        fillOpacity: 0.95,
      });
      marker.bindPopup(
        `<div style="font-size:14px;min-width:195px;line-height:1.45">
          <div style="font-weight:600;color:${C.ink};margin-bottom:4px">${pt.point_id} · ${pt.category}</div>
          <div style="color:${C.ink2}">Reference: <code style="color:${C.ink}">${pt.suggested_label}</code></div>
          <div style="color:${C.ink2}">Queue output: <code style="color:${C.ink}">${pt.model_output}</code></div>
          ${pt.matched_site_id ? `<div style="color:${C.review};margin-top:4px;font-family:${FONT_CODE}">Matched ${pt.matched_site_id} (${pt.match_distance_m} m)</div>` : ''}
        </div>`
      );
      group.addLayer(marker);
    });
    group.addTo(map);
    valLayerRef.current = group;
  }, [validationPoints, showValidation]);

  // Fly to selected site or validation point
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToTarget) return;
    const targetZoom = flyToTarget.zoom ?? (imageryMode === 'esri_wayback' ? 17 : 16);
    map.flyTo([flyToTarget.lat, flyToTarget.lon], targetZoom, { duration: 0.55 });
  }, [flyToTarget, imageryMode]);

  // Pointer drag handler for split-screen divider
  const handlePointerMove = useCallback((e: PointerEvent) => {
    if (!draggingRef.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setSwipePct(Math.max(5, Math.min(95, pct)));
  }, []);

  const handlePointerUp = useCallback(() => {
    draggingRef.current = false;
  }, []);

  useEffect(() => {
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [handlePointerMove, handlePointerUp]);

  // Format crisp verified capture labels for HUD
  const p1ResLabel =
    imageryMode === 'esri_wayback'
      ? waybackMeta?.period_1.resolution_m
        ? `${waybackMeta.period_1.resolution_m} m`
        : '0.31 m'
      : imageryMode === 'sen2sr_2_5m'
        ? '2.5 m SR'
        : '10 m';

  const p2ResLabel =
    imageryMode === 'esri_wayback'
      ? waybackMeta?.period_2.resolution_m
        ? `${waybackMeta.period_2.resolution_m} m`
        : '0.50 m'
      : imageryMode === 'sen2sr_2_5m'
        ? '2.5 m SR'
        : '10 m';

  const p1DateText =
    imageryMode === 'esri_wayback'
      ? waybackMeta?.period_1.capture_date ?? '2023-10-29'
      : config.period_1;

  const p2DateText =
    imageryMode === 'esri_wayback'
      ? waybackMeta?.period_2.capture_date ?? '2025-11-02'
      : config.period_2;

  return (
    <div
      ref={attachRoot}
      className="cn-map-root relative h-full w-full select-none overflow-hidden bg-void"
      style={{ '--cn-right-inset': `${rightInset}px` } as React.CSSProperties}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Draggable & Keyboard-Accessible Split-Swipe Curtain Divider */}
      {compareView === 'swipe' && (
        <div
          style={{ left: `${swipePct}%` }}
          role="slider"
          tabIndex={0}
          aria-label="Before and after imagery split curtain"
          aria-valuemin={5}
          aria-valuemax={95}
          aria-valuenow={Math.round(swipePct)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              stepSwipe(-5);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              stepSwipe(5);
            }
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            draggingRef.current = true;
          }}
          className="cn-swipe-divider absolute top-0 bottom-0 z-[520] w-[1.5px] -translate-x-1/2 cursor-ew-resize bg-ink/80 shadow-[0_0_8px_rgba(0,0,0,0.85)]"
          title="Drag or use Left/Right arrows to compare Before vs After imagery"
        >
          <div className="absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-line-strong bg-panel/95 text-ink shadow-xl hover:border-glint">
            <GripVertical className="h-4 w-4 text-ink-2" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* Floating Bottom-Center Split-Swipe & Verified Capture-Date HUD */}
      {/* Centred on the part of the map not covered by the left panel; never pushed past either edge */}
      <div
        className="pointer-events-none absolute bottom-4 z-[530] flex px-3"
        style={{
          left: barLeft,
          right: barRight,
          justifyContent: 'safe center',
          transition: 'left 520ms var(--ease), right 520ms var(--ease)',
        }}
      >
      <div className="cn-panel pointer-events-auto flex items-center gap-2.5 whitespace-nowrap rounded-full py-1 pr-1.5 pl-3 text-[13px]">
        {/* Before */}
        <div className="flex shrink-0 items-center gap-2" title={imageryMode === 'esri_wayback' ? `Before: ${waybackMeta?.period_1.source ?? 'Vivid Advanced'}` : 'Before: Sentinel-2B L2A'}>
          <span className="h-2 w-2 shrink-0 rounded-full bg-ink-3" aria-hidden="true" />
          <span className="text-ink-3">Before</span>
          <span className="font-mono font-medium text-ink">{p1DateText}</span>
          <span className="font-mono text-[12px] text-ink-3">{p1ResLabel}</span>
        </div>

        <div className="h-4 w-px shrink-0 bg-line" aria-hidden="true" />

        {/* Compare Mode Switcher + Accessible Keyboard/Button Swipe Step */}
        <div className="flex shrink-0 items-center gap-1">
          {compareView === 'swipe' && (
            <button
              type="button"
              onClick={() => stepSwipe(-10)}
              aria-label="Move comparison divider left"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <div
            className="relative grid grid-cols-3 items-center rounded-full border border-line bg-void p-0.5"
            role="group"
            aria-label="Comparison view mode"
          >
            <span
              aria-hidden="true"
              className="cn-tab-indicator absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-full bg-raised-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
              style={{ transform: `translateX(${['p1', 'swipe', 'p2'].indexOf(compareView) * 100}%)` }}
            />
            {(
              [
                ['p1', 'Before'],
                ['swipe', 'Split'],
                ['p2', 'After'],
              ] as [CompareView, string][]
            ).map(([view, lbl]) => (
              <button
                key={view}
                type="button"
                aria-pressed={compareView === view}
                onClick={() => onChangeCompareView(view)}
                className={`relative z-[1] rounded-full px-2.5 py-1 text-[13px] font-medium ${
                  compareView === view ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {compareView === 'swipe' && (
            <button
              type="button"
              onClick={() => stepSwipe(10)}
              aria-label="Move comparison divider right"
              className="flex h-7 w-7 items-center justify-center rounded-md border border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="h-4 w-px shrink-0 bg-line" aria-hidden="true" />

        {/* After */}
        <div className="flex shrink-0 items-center gap-2 pr-1.5" title={imageryMode === 'esri_wayback' ? `After: ${waybackMeta?.period_2.source ?? 'Vivid Advanced'}` : 'After: Sentinel-2B L2A'}>
          <span className="h-2 w-2 shrink-0 rounded-full bg-review" aria-hidden="true" />
          <span className="text-ink-3">After</span>
          <span className="font-mono font-medium text-ink">{p2DateText}</span>
          <span className="font-mono text-[12px] text-ink-3">{p2ResLabel}</span>
        </div>
      </div>
      </div>

      {/* Compact Top-Right Map Legend Pill */}
      <div style={{ right: rightInset + 46, transition: 'right 520ms var(--ease)' }} className="cn-panel pointer-events-none absolute top-3 z-[500] flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-[13px] text-ink-2">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] border border-review bg-review/20" />
          <span>requires_review</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-3 border-t border-dashed border-glint-strong" />
          <span>527 km² AOI</span>
        </span>
        {imageryMode === 'esri_wayback' && (
          <span className="border-l border-line pl-2.5 text-ink-3">
            Visual Audit · S2 Detections
          </span>
        )}
      </div>
    </div>
  );
};
