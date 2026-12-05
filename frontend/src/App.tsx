import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  LayoutDashboard,
  Map as MapIcon,
  MapPin,
  RotateCcw,
  Search,
  SlidersHorizontal,
  CirclePlay,
  X,
} from 'lucide-react';
import { ScoreHistogram } from './components/ScoreHistogram';
import { SwipeMap } from './components/SwipeMap';
import { Dashboard } from './components/Dashboard';
import { ModelPicker, SelectMenu } from './components/ModelPicker';
import { useCountUp } from './hooks';
import type {
  AnalyzeParams,
  AnalyzeResponse,
  AppConfig,
  CompareView,
  ImageryMode,
  ModelMode,
  ReviewSite,
  Triage,
  WaybackPointMetadata,
} from './types';

const SUPPORTS_VT = typeof document !== 'undefined' && 'startViewTransition' in document;
const BODY_ANIM = SUPPORTS_VT ? 'cn-drawer-body' : 'cn-drawer-body cn-fade';

const TIER_HELP: Record<'A' | 'B' | 'C', string> = {
  A: 'Tier A: non-field signature (not stubble or plowed ground); review first',
  B: 'Tier B: mixed signature; could be bare ground or stubble',
  C: 'Tier C: field-like signature (probable harvest, fallow or plowing); review last',
};
// Cadastre context as a plain phrase for the card's meta line; the help text goes in the tooltip
const CAD_LABEL: Record<string, { text: string; help: string; flag?: boolean }> = {
  registered_building: { text: 'on a registered building parcel', help: 'Footprint lies on a registered building parcel in the Dec-2026 national cadastre snapshot (registered later than the imagery; legal status at construction time is not established)' },
  registered_plot: { text: 'on a registered plot', help: 'Footprint lies on a registered plot without a building record' },
  agricultural_parcel: { text: 'on a farmland parcel', help: 'Footprint lies on a registered agricultural parcel with no building record; field-like unless imagery shows structures' },
  mixed: { text: 'across several parcels', help: 'Footprint straddles several registered parcels' },
  no_parcel: { text: 'no cadastre parcel', help: 'No registered parcel under the footprint in the Dec-2026 cadastre snapshot', flag: true },
};

/** Review tier as a solid keycap: the letter is the label, the fill is the tier colour. */
const TierKey: React.FC<{ tier: 'A' | 'B' | 'C' }> = ({ tier }) => (
  <span
    title={TIER_HELP[tier]}
    aria-label={`Tier ${tier}`}
    className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] font-display text-[12px] leading-none font-extrabold ${
      tier === 'A'
        ? 'bg-tier-a text-void'
        : tier === 'B'
          ? 'bg-review text-void'
          : 'border border-line-strong text-ink-3'
    }`}
  >
    {tier}
  </span>
);

/** Tab on the outer edge of a panel. It moves with the panel, so it stays reachable when the panel is hidden. */
const PanelHandle: React.FC<{ side: 'left' | 'right'; open: boolean; onToggle: () => void; label: string }> = ({
  side,
  open,
  onToggle,
  label,
}) => {
  // Chevron points the way the panel will move
  const pointsLeft = side === 'left' ? open : !open;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      aria-expanded={open}
      title={label}
      className={`cn-panel absolute top-3 z-[1] flex h-9 w-7 items-center justify-center text-ink-2 hover:text-ink ${
        side === 'left' ? 'left-full ml-1.5 rounded-r-lg rounded-l-md' : 'right-full mr-1.5 rounded-l-lg rounded-r-md'
      }`}
    >
      <ChevronLeft
        className="h-4 w-4"
        style={{ transform: pointsLeft ? 'none' : 'rotate(180deg)', transition: 'transform 520ms var(--ease)' }}
        aria-hidden="true"
      />
    </button>
  );
};

const changeLabel = (t: string) => {
  const s = t.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const TRIAGE_KEY = 'ccrq.triage.v1';

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}


function formatNumber(n: number, digits = 0): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [params, setParams] = useState<AnalyzeParams | null>(null);
  const [smoothDisplay, setSmoothDisplay] = useState<boolean>(true);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  // Verified sub-meter Wayback capture-date metadata for current site / map center
  const [waybackMeta, setWaybackMeta] = useState<WaybackPointMetadata | null>(null);
  const metaAbortRef = useRef<AbortController | null>(null);

  // Default to verified sub-meter Esri Wayback (0.31m - 0.50m) with 1-click 2.5m SEN2SR & 10m S2 switchers
  const [imageryMode, setImageryMode] = useState<ImageryMode>('s2_10m');
  const [compareView, setCompareView] = useState<CompareView>('swipe');
  const [showPolygons, setShowPolygons] = useState<boolean>(true);
  const [showHeatmap, setShowHeatmap] = useState<boolean>(false);
  const [showBinaryMask, setShowBinaryMask] = useState<boolean>(false);
  const [showValidation, setShowValidation] = useState<boolean>(true);
  const [showOsmContext, setShowOsmContext] = useState<boolean>(false);
  const [showAdvancedWeights, setShowAdvancedWeights] = useState<boolean>(false);
  const [showDemoGuide, setShowDemoGuide] = useState<boolean>(false);

  // Collapsible map-first panels
  const [view, setView] = useState<'map' | 'dashboard'>('map');
  const [leftOpen, setLeftOpen] = useState<boolean>(true);
  // Staggered reveal delays apply to the first load only; reopening a panel slides in at once
  const [booted, setBooted] = useState<boolean>(false);
  const [rightOpen, setRightOpen] = useState<boolean>(true);

  // Right inspector & queue state
  const [activeTab, setActiveTab] = useState<'top20' | 'queue' | 'validation'>('top20');
  // Tab change as a morph: the browser snapshots the drawer body and slides/cross-fades it
  // (View Transitions API; see ::view-transition rules in index.css). Falls back to a plain fade.
  const switchTab = useCallback(
    (next: 'top20' | 'queue' | 'validation') => {
      if (next === activeTab) return;
      const order = ['top20', 'queue', 'validation'];
      const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
      if (!SUPPORTS_VT || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setActiveTab(next);
        return;
      }
      document.documentElement.dataset.tabDir = order.indexOf(next) > order.indexOf(activeTab) ? 'next' : 'prev';
      doc.startViewTransition!(() => flushSync(() => setActiveTab(next)));
    },
    [activeTab],
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sortKey, setSortKey] = useState<'priority_rank' | 'area_m2' | 'mean_prob'>('priority_rank');
  const [visibleCount, setVisibleCount] = useState<number>(80);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const [analysisVersion, setAnalysisVersion] = useState<number>(0);
  const [triage, setTriage] = useState<Record<string, Triage>>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(TRIAGE_KEY) ?? '{}');
    } catch {
      return {};
    }
  });
  const [tierFilter, setTierFilter] = useState<string>('all');
  const [flyToTarget, setFlyToTarget] = useState<{ lat: number; lon: number; zoom?: number; seq: number } | null>(null);

  const debounceRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fetchWaybackMeta = useCallback(async (lat: number, lon: number) => {
    if (metaAbortRef.current) metaAbortRef.current.abort();
    const ctrl = new AbortController();
    metaAbortRef.current = ctrl;
    try {
      const res = await fetch(`/api/wayback/metadata?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, {
        signal: ctrl.signal,
      });
      if (!res.ok) return;
      const data: WaybackPointMetadata = await res.json();
      setWaybackMeta(data);
    } catch {
      // Ignore aborted or offline metadata lookups cleanly
    }
  }, []);

  // Bootstrap config & initial AOI center Wayback metadata
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/config');
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload.detail || `Server returned HTTP ${res.status}`);
        }
        const cfg: AppConfig = await res.json();
        if (!alive) return;
        setConfig(cfg);
        setParams({
          model_mode: cfg.defaults.model_mode,
          prob_threshold: cfg.defaults.prob_threshold,
          soil_suppression: cfg.defaults.soil_suppression,
          field_penalty: cfg.defaults.field_penalty,
          mmu_m2: cfg.defaults.mmu_m2,
          weight_btc: cfg.defaults.weight_btc,
          weight_siamunet_sr: cfg.defaults.weight_siamunet_sr,
          weight_spectral: cfg.defaults.weight_spectral,
        });
        const [minx, miny, maxx, maxy] = cfg.aoi_meta.bounds_wgs84;
        fetchWaybackMeta((miny + maxy) / 2, (minx + maxx) / 2);
      } catch (err) {
        if (alive) setSetupError(err instanceof Error ? err.message : 'Unable to reach backend API.');
      }
    })();
    return () => {
      alive = false;
    };
  }, [fetchWaybackMeta]);

  useEffect(() => {
    if (!config || booted) return;
    const id = window.setTimeout(() => setBooted(true), 900);
    return () => window.clearTimeout(id);
  }, [config, booted]);

  const shownSites = useCountUp(analysis?.summary.candidate_change_sites_count);
  const shownArea = useCountUp(analysis?.summary.candidate_change_total_area_ha);

  // Debounced live re-segmentation request
  useEffect(() => {
    if (!params) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);

    debounceRef.current = window.setTimeout(async () => {
      if (abortRef.current) abortRef.current.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      const t0 = performance.now();
      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...params, include_geojson: true, smooth_display: smoothDisplay }),
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`Analysis failed (${res.status})`);
        const data: AnalyzeResponse = await res.json();
        setAnalysis(data);
        setAnalysisVersion((v) => v + 1);
        setLatencyMs(Math.round(performance.now() - t0));
        if (data.review_queue.length > 0) {
          setSelectedSiteId((prev) =>
            prev && data.review_queue.some((s) => s.site_id === prev) ? prev : data.review_queue[0].site_id
          );
        } else {
          setSelectedSiteId(null);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') console.error(err);
      } finally {
        setLoading(false);
      }
    }, 180);

    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [params, smoothDisplay]);

  const selectedSite: ReviewSite | null = useMemo(() => {
    if (!analysis || !selectedSiteId) return null;
    return analysis.review_queue.find((s) => s.site_id === selectedSiteId) ?? null;
  }, [analysis, selectedSiteId]);

  const filteredQueue = useMemo(() => {
    if (!analysis) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = analysis.review_queue.filter((s) => {
      if (typeFilter !== 'all' && s.change_type !== typeFilter) return false;
      if (tierFilter !== 'all' && s.review_tier !== tierFilter) return false;
      if (!q) return true;
      return (
        s.site_id.toLowerCase().includes(q) ||
        s.priority_reason.toLowerCase().includes(q) ||
        s.change_type.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortKey === 'area_m2') return b.area_m2 - a.area_m2;
      if (sortKey === 'mean_prob') return b.mean_prob - a.mean_prob;
      return a.priority_rank - b.priority_rank;
    });
  }, [analysis, searchQuery, typeFilter, tierFilter, sortKey]);

  const topSites = useMemo(() => (analysis ? analysis.review_queue.slice(0, 20) : []), [analysis]);
  const triagedCount = topSites.filter((s) => (triage[s.site_id] ?? 'pending') !== 'pending').length;

  const setTriageFor = (siteId: string, val: Triage) => {
    setTriage((prev) => {
      const next = { ...prev, [siteId]: val };
      try {
        window.localStorage.setItem(TRIAGE_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable: triage still works for this session
      }
      return next;
    });
  };

  const exportTriagedCsv = () => {
    const cols = ['site_id', 'priority_rank', 'lat', 'lon', 'area_m2', 'review_tier', 'cad_class', 'change_type', 'status', 'triage', 'priority_reason', 'evidence_note'];
    const rows = topSites.map((s) => [s.site_id, s.priority_rank, s.lat, s.lon, s.area_m2, s.review_tier, s.cad_class ?? '', s.change_type, s.status, triage[s.site_id] ?? 'pending', s.priority_reason, s.evidence_note]);
    const csv = [cols.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'top20_review_triage.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSelectSite = useCallback(
    (siteId: string) => {
      setSelectedSiteId(siteId);
      setActiveTab((t) => (t === 'validation' ? 'queue' : t));
      setRightOpen(true);
      const site = analysis?.review_queue.find((s) => s.site_id === siteId);
      if (site) {
        setFlyToTarget({
          lat: site.lat,
          lon: site.lon,
          zoom: imageryMode === 'esri_wayback' ? 17 : 16,
          seq: Date.now(),
        });
        fetchWaybackMeta(site.lat, site.lon);
      }
    },
    [analysis, fetchWaybackMeta, imageryMode]
  );

  // Keyboard Up / Down navigation through Review Queue
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (activeTab !== 'queue' || !filteredQueue.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = filteredQueue.findIndex((s) => s.site_id === selectedSiteId);
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(filteredQueue.length - 1, curIdx + 1)
            : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        handleSelectSite(filteredQueue[nextIdx].site_id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, filteredQueue, selectedSiteId, handleSelectSite]);

  const handleResetDefaults = () => {
    if (!config) return;
    setParams({
      model_mode: config.defaults.model_mode,
      prob_threshold: config.defaults.prob_threshold,
      soil_suppression: config.defaults.soil_suppression,
      field_penalty: config.defaults.field_penalty,
      mmu_m2: config.defaults.mmu_m2,
      weight_btc: config.defaults.weight_btc,
      weight_siamunet_sr: config.defaults.weight_siamunet_sr,
      weight_spectral: config.defaults.weight_spectral,
    });
  };

  const buildExportUrl = (artifact: string) => {
    if (!params) return '#';
    const qs = new URLSearchParams({
      model_mode: params.model_mode,
      prob_threshold: params.prob_threshold.toFixed(3),
      soil_suppression: params.soil_suppression.toFixed(3),
      field_penalty: params.field_penalty.toFixed(3),
      mmu_m2: params.mmu_m2.toFixed(0),
      weight_btc: params.weight_btc.toFixed(3),
      weight_siamunet_sr: params.weight_siamunet_sr.toFixed(3),
      weight_spectral: params.weight_spectral.toFixed(3),
    });
    return `/api/export/${artifact}?${qs.toString()}`;
  };

  if (setupError) {
    return (
      <div className="flex h-screen items-center justify-center bg-void p-6 text-ink">
        <div className="max-w-lg rounded-xl border border-line bg-panel p-6">
          <h1 className="text-base font-semibold tracking-tight text-ink">
            The analysis server isn't ready
          </h1>
          <p className="mt-2.5 text-[15px] leading-relaxed text-ink-3">{setupError}</p>
          <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-void p-3 font-mono text-[14px] text-glint-strong">
            python -m backend.pipeline.run_pipeline
          </pre>
        </div>
      </div>
    );
  }

  if (!config || !params) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-6 bg-void text-ink-2">
        <div className="relative h-32 w-48">
          <img src="/brand/cosmonova-mark.png" alt="" className="cn-loader-mark absolute inset-0 h-full w-full object-contain" />
          {/* A light sweeps round an orbit drawn over the logo's ring */}
          <svg viewBox="0 0 192 128" className="absolute inset-0 h-full w-full" aria-hidden="true">
            <ellipse
              cx="96"
              cy="66"
              rx="90"
              ry="26"
              transform="rotate(-14 96 66)"
              fill="none"
              stroke="var(--color-glint-strong)"
              strokeWidth="1.6"
              strokeLinecap="round"
              pathLength={100}
              className="cn-loader-ring"
            />
          </svg>
        </div>
        <div className="cn-fade flex flex-col items-center gap-1.5" role="status">
          <span className="font-display text-[14px] font-medium tracking-[0.3em] text-ink">COSMONOVA</span>
          <span className="text-[14px] text-ink-3">Loading the New Tashkent review queue…</span>
        </div>
      </div>
    );
  }

  const summary = analysis?.summary;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-void text-ink">
      {/* Top bar */}
      <header className="cn-reveal-down flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-line bg-void px-3.5">
        {/* Brand: team mark and wordmark, then the product name */}
        <div className="flex shrink-0 items-center gap-3">
          <a href="/" className="flex items-center gap-2" aria-label="COSMONOVA, reload the review queue">
            <img src="/brand/cosmonova-mark.png" alt="" className="h-8 w-8 shrink-0 object-contain" />
            <img src="/brand/cosmonova-wordmark.png" alt="" className="h-[13px] w-auto" />
          </a>
          <h1 className="sr-only">{config.app_title}</h1>
          {/* Map / dashboard switch */}
          <div className="relative ml-1 grid grid-cols-2 rounded-full border border-line bg-panel p-0.5" role="group" aria-label="View">
            <span
              aria-hidden="true"
              className="cn-tab-indicator absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/2)] rounded-full bg-raised-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
              style={{ transform: `translateX(${view === 'map' ? 0 : 100}%)` }}
            />
            {(
              [
                ['map', 'Map', MapIcon],
                ['dashboard', 'Dashboard', LayoutDashboard],
              ] as const
            ).map(([v, label, Icon]) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`relative z-[1] flex items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[14px] font-medium ${
                  view === v ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Center Segmented Imagery Resolution Switcher */}
        <div
          className={`flex shrink-0 items-center whitespace-nowrap rounded-full border border-line bg-panel p-0.5 transition-[opacity,visibility] duration-200 ${view === 'dashboard' ? 'invisible opacity-0' : ''}`}
          role="group"
          aria-label="Map imagery resolution source"
        >
          {(
            [
              ['esri_wayback', '0.3 m', 'Verified 0.31-0.50m Esri Wayback (2023 vs 2025)'],
              ['sen2sr_2_5m', '2.5 m AI', 'AI-enhanced from 10 m Sentinel-2 (SEN2SRLite). Not an observation: fine detail is model-generated.'],
              ['s2_10m', '10 m S2', 'Native Copernicus Sentinel-2B L2A, 10 m. This is the data the detections are computed from.'],
            ] as [ImageryMode, string, string][]
          ).map(([mode, label, tip]) => (
            <button
              key={mode}
              type="button"
              title={tip}
              aria-pressed={imageryMode === mode}
              onClick={() => setImageryMode(mode)}
              className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[14px] font-medium ${
                imageryMode === mode
                  ? 'bg-raised-2 text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  : 'text-ink-3 hover:text-ink-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Headline numbers for the current settings */}
        <dl className="hidden shrink-0 items-baseline gap-4 whitespace-nowrap lg:flex">
          <div className="flex items-baseline gap-1.5">
            <dt className="text-[13px] text-ink-3">Sites</dt>
            <dd className="font-mono text-[15px] font-semibold text-review">
              {shownSites !== undefined ? formatNumber(Math.round(shownSites)) : '—'}
            </dd>
          </div>
          <div className="flex items-baseline gap-1.5">
            <dt className="text-[13px] text-ink-3">Area</dt>
            <dd className="font-mono text-[15px] font-semibold text-ink">
              {shownArea !== undefined ? `${formatNumber(shownArea, 1)} ha` : '—'}
            </dd>
          </div>
          <div className="flex items-baseline gap-1.5" title="Change threshold and minimum mapping unit">
            <dt className="text-[13px] text-ink-3">Threshold</dt>
            <dd className="font-mono text-[14px] text-ink-2">
              {params.prob_threshold.toFixed(2)}, {formatNumber(params.mmu_m2)} m²
            </dd>
          </div>
        </dl>

        {/* Walkthrough */}
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setShowDemoGuide(true)}
            aria-label="Open the walkthrough"
            className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-panel px-3 text-[14px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
          >
            <CirclePlay className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden 2xl:inline">Walkthrough</span>
          </button>
        </div>
      </header>

      {/* Workspace: map with floating panels */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {view === 'dashboard' && (
          <div className="cn-fade absolute inset-0 z-[700] bg-void">
            <Dashboard
              config={config}
              analysis={analysis}
              triage={triage}
              exportCsvUrl={buildExportUrl('review_queue.csv')}
              onTriage={setTriageFor}
              onOpenSite={(id) => {
                setView('map');
                setActiveTab('top20');
                handleSelectSite(id);
              }}
            />
          </div>
        )}
        {/* Map */}
        <main className="relative isolate min-w-0 flex-1">
          {loading && <div className="cn-scan-track z-[560]" role="progressbar" aria-label="Updating the review queue" />}
          <SwipeMap
            config={config}
            params={params}
            geojson={analysis?.geojson ?? null}
            validationPoints={analysis?.validation_results ?? []}
            selectedSiteId={selectedSiteId}
            flyToTarget={flyToTarget}
            imageryMode={imageryMode}
            compareView={compareView}
            onChangeCompareView={setCompareView}
            waybackMeta={waybackMeta}
            showPolygons={showPolygons}
            showHeatmap={showHeatmap}
            showBinaryMask={showBinaryMask}
            showValidation={showValidation}
            showOsmContext={showOsmContext}
            onSelectSite={handleSelectSite}
            onMapCenterChange={fetchWaybackMeta}
            leftInset={leftOpen ? 332 : 0}
            rightInset={rightOpen ? 420 : 0}
          />

          {/* Left controls panel: floats over the map and slides out as one piece with its handle */}
          <div
            className="absolute top-3 bottom-3 left-3 z-[540] w-[320px]"
            style={{
              transform: leftOpen ? 'translateX(0)' : 'translateX(calc(-100% - 12px))',
              transition: 'transform 520ms var(--ease)',
            }}
          >
            <PanelHandle
              side="left"
              open={leftOpen}
              onToggle={() => setLeftOpen((v) => !v)}
              label={leftOpen ? 'Hide controls' : 'Show controls'}
            />
            <aside
              aria-label="Segmentation and map controls"
              inert={!leftOpen}
              className={`cn-panel cn-reveal-left ${booted ? '' : 'cn-delay-1'} flex h-full flex-col gap-2.5 overflow-y-auto rounded-xl p-2.5`}
              style={{ opacity: leftOpen ? 1 : 0.6, transition: 'opacity 520ms var(--ease)' }}
            >
              {/* Live Segmentation Engine */}
              <section>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-glint-strong" aria-hidden="true" />
                    Detection settings
                  </span>
                  <span className="font-mono text-[13px] text-ink-3">
                    {loading ? 'updating…' : latencyMs !== null ? `${latencyMs} ms` : ''}
                  </span>
                </div>

                <div className="text-[13px] font-medium text-ink-3">Model</div>
                <div className="mt-1">
                  <ModelPicker
                    models={config.models}
                    value={params.model_mode}
                    onChange={(id) => setParams({ ...params, model_mode: id })}
                  />
                </div>

                {/* Change threshold: set on the score distribution (drag, arrow keys or type a value) */}
                <div className="mt-2.5">
                  {analysis && (
                    <ScoreHistogram
                      bins={analysis.histogram}
                      threshold={params.prob_threshold}
                      onChange={(v) => setParams((prev) => (prev ? { ...prev, prob_threshold: v } : prev))}
                    />
                  )}
                </div>

                {/* Bare-Soil / Agriculture Suppression */}
                <div className="mt-2.5">
                  <div className="mb-1 flex items-center justify-between text-[14px]">
                    <label htmlFor="soil-slider" className="text-ink-2">
                      Bare-soil filter
                    </label>
                    <span className="font-mono font-medium text-ink">
                      {Math.round(params.soil_suppression * 100)}%
                    </span>
                  </div>
                  <input
                    id="soil-slider"
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={params.soil_suppression}
                    onChange={(e) => setParams({ ...params, soil_suppression: parseFloat(e.target.value) })}
                    className="cn-slider"
                  />
                </div>

                {/* Field-likeness penalty */}
                <div className="mt-2.5">
                  <div className="mb-1 flex items-center justify-between text-[14px]">
                    <label htmlFor="field-slider" className="text-ink-2">
                      Field-likeness penalty
                    </label>
                    <span className="font-mono font-medium text-ink">
                      {Math.round(params.field_penalty * 100)}%
                    </span>
                  </div>
                  <input
                    id="field-slider"
                    type="range"
                    min={0}
                    max={0.6}
                    step={0.05}
                    value={params.field_penalty}
                    onChange={(e) => setParams({ ...params, field_penalty: parseFloat(e.target.value) })}
                    className="cn-slider"
                  />
                </div>

                {/* Minimum site size */}
                <div className="mt-2.5">
                  <div className="mb-1 flex items-center justify-between text-[14px]">
                    <label htmlFor="mmu-slider" className="text-ink-2">
                      Minimum site size
                    </label>
                    <span className="font-mono font-medium text-ink">
                      {formatNumber(params.mmu_m2)} m²
                    </span>
                  </div>
                  <input
                    id="mmu-slider"
                    type="range"
                    min={500}
                    max={5000}
                    step={100}
                    value={params.mmu_m2}
                    onChange={(e) => setParams({ ...params, mmu_m2: parseFloat(e.target.value) })}
                    className="cn-slider"
                  />
                  <div className="mt-1 flex justify-between font-mono text-[12px] text-ink-4">
                    <span>500 m²</span>
                    <span>1,000 m²</span>
                    <span>5,000 m²</span>
                  </div>
                </div>

                {/* Hybrid Model blend weights */}
                {params.model_mode === 'hybrid' && (
                  <div className="mt-2.5 border-t border-line pt-2">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedWeights((v) => !v)}
                      className="flex items-center gap-1 text-[14px] font-medium text-ink-3 hover:text-ink"
                    >
                      {showAdvancedWeights ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Model blend weights
                    </button>
                    {showAdvancedWeights && (
                      <div className="mt-2 space-y-2 text-[13px]">
                        {(
                          [
                            ['BTC-B OSCD (10m)', 'weight_btc'],
                            ['SiamUNet (demoted, ~0 output)', 'weight_siamunet_sr'],
                            ['SWIR Spectral', 'weight_spectral'],
                          ] as [string, 'weight_btc' | 'weight_siamunet_sr' | 'weight_spectral'][]
                        ).map(([lbl, key]) => (
                          <div key={key}>
                            <div className="mb-0.5 flex justify-between text-ink-3">
                              <span>{lbl}</span>
                              <span className="font-mono text-ink-2">{params[key].toFixed(2)}</span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={params[key]}
                              onChange={(e) => setParams({ ...params, [key]: parseFloat(e.target.value) })}
                              className="cn-slider"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleResetDefaults}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-line bg-raised py-1.5 text-[14px] font-medium text-ink-2 hover:border-line-strong hover:bg-raised-2 hover:text-ink"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset to tuned defaults
                </button>
              </section>

              <div className="h-px bg-line" aria-hidden="true" />

              {/* Map layers */}
              <section>
                <div className="mb-1.5 text-[14px] font-semibold text-ink">Map layers</div>
                <div className="space-y-1.5 text-[14px]">
                  {[
                    ['Candidate sites', showPolygons, setShowPolygons],
                    ['Smooth outlines (display only)', smoothDisplay, setSmoothDisplay],
                    ['Change probability heatmap', showHeatmap, setShowHeatmap],
                    ['Detection mask', showBinaryMask, setShowBinaryMask],
                    ['26 validation points', showValidation, setShowValidation],
                    ['OSM roads and buildings (context)', showOsmContext, setShowOsmContext],
                  ].map(([label, checked, setter]) => (
                    <label
                      key={label as string}
                      className="flex items-center justify-between gap-2 text-ink-2 hover:text-ink"
                    >
                      <span>{label as string}</span>
                      <input
                        type="checkbox"
                        checked={checked as boolean}
                        onChange={(e) => (setter as React.Dispatch<React.SetStateAction<boolean>>)(e.target.checked)}
                        className="cn-check"
                      />
                    </label>
                  ))}
                </div>
              </section>

              <div className="h-px bg-line" aria-hidden="true" />

              {/* Stage 1 Exports */}
              <section>
                <div className="mb-1.5 flex items-center gap-1.5 text-[14px] font-semibold text-ink">
                  <Download className="h-3.5 w-3.5 text-ink-3" aria-hidden="true" />
                  Downloads
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {[
                    ['review_queue.csv', 'Queue CSV'],
                    ['review_queue.geojson', 'Queue GeoJSON'],
                    ['candidate_sites.gpkg', 'Polygons GPKG'],
                    ['review_zones.gpkg', 'Sub-zones GPKG'],
                    ['summary_metrics.csv', 'Summary CSV'],
                    ['validation_results.csv', 'Validation CSV'],
                  ].map(([file, label]) => (
                    <a
                      key={file}
                      href={buildExportUrl(file)}
                      download={file}
                      className="rounded-md border border-line bg-raised px-2 py-1.5 text-center text-[13px] font-medium text-ink-2 hover:border-line-strong hover:bg-raised-2 hover:text-ink"
                    >
                      {label}
                    </a>
                  ))}
                </div>
              </section>
            </aside>
          </div>
        </main>

        {/* Right panel: review queue and 26-point check */}
        <div
          className="absolute top-0 right-0 bottom-0 z-[545] w-[420px]"
          style={{
            transform: rightOpen ? 'translateX(0)' : 'translateX(100%)',
            transition: 'transform 520ms var(--ease)',
          }}
        >
          <PanelHandle
            side="right"
            open={rightOpen}
            onToggle={() => setRightOpen((v) => !v)}
            label={rightOpen ? 'Hide review queue' : 'Show review queue'}
          />
          <aside
            aria-label="Review queue and diagnostic validation"
            inert={!rightOpen}
            className={`cn-reveal-right ${booted ? '' : 'cn-delay-2'} flex h-full flex-col border-l border-line bg-panel`}
          >
            {/* Tabs */}
            <div className="shrink-0 border-b border-line p-2.5">
              <div className="relative grid grid-cols-3 rounded-full border border-line bg-void p-0.5">
                {/* Indicator slides to the active tab */}
                <span
                  aria-hidden="true"
                  className="cn-tab-indicator absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-full bg-raised-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                  style={{ transform: `translateX(${['top20', 'queue', 'validation'].indexOf(activeTab) * 100}%)` }}
                />
                {(
                  [
                    ['top20', 'Top 20'],
                    ['queue', `Queue (${summary?.candidate_change_sites_count ?? 0})`],
                    ['validation', '26-Pt'],
                  ] as ['top20' | 'queue' | 'validation', string][]
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={activeTab === tab}
                    onClick={() => switchTab(tab)}
                    className={`relative z-[1] rounded-full py-1.5 text-[14px] font-medium ${
                      activeTab === tab ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>


            {activeTab === 'top20' ? (
              <div className={`${BODY_ANIM} flex min-h-0 flex-1 flex-col`}>
                <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
                  <div className="text-[14px] font-semibold text-ink">Top 20 to review</div>
                  <span
                    className="font-mono text-[13px] text-ink-3"
                    title="Triage is stored in this browser and added to the CSV. The official status stays requires_review: physical change only, not a legal finding."
                  >
                    {triagedCount}/{topSites.length} triaged
                  </span>
                  <button
                    type="button"
                    onClick={exportTriagedCsv}
                    className="cn-chrome ml-auto flex items-center gap-1 rounded-md px-2.5 py-1 text-[13px] font-semibold"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    Export CSV
                  </button>
                </div>
                <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
                  {topSites.map((site) => {
                    const t = triage[site.site_id] ?? 'pending';
                    const active = site.site_id === selectedSiteId;
                    return (
                      <div key={site.site_id} className={`px-3 py-2.5 ${active ? 'bg-raised-2 shadow-[inset_2px_0_0_var(--color-glint)]' : ''}`}>
                        <button type="button" onClick={() => handleSelectSite(site.site_id)} className="block w-full text-left">
                          <div className="flex items-center gap-2">
                            <TierKey tier={site.review_tier} />
                            <span className="font-mono text-[14px] font-semibold text-ink">{site.site_id}</span>
                            <span className="font-mono text-[13px] text-ink-4">#{site.priority_rank}</span>
                            <span className="ml-auto font-mono text-[13px] text-ink-2">{(site.area_m2 / 10000).toFixed(2)} ha</span>
                          </div>
                          <p className="mt-0.5 truncate text-[13px] text-ink-3">
                            {changeLabel(site.change_type)}
                            {site.cad_class && CAD_LABEL[site.cad_class] && (
                              <span title={CAD_LABEL[site.cad_class].help} className={CAD_LABEL[site.cad_class].flag ? 'text-review' : ''}>
                                {', '}
                                {CAD_LABEL[site.cad_class].text}
                              </span>
                            )}
                          </p>
                          <img
                            src={`/api/thumb/${site.site_id}.png?v=${analysisVersion}`}
                            alt={`Sentinel-2 10 m before (2023) and after (2025) for ${site.site_id}`}
                            loading="lazy"
                            className="mt-1.5 w-full rounded-md border border-line bg-void"
                          />
                          <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-ink-3" title={site.priority_reason}>{site.priority_reason}</p>
                        </button>
                        <div className="relative mt-1.5 grid grid-cols-3 rounded-lg border border-line bg-void p-0.5" role="group" aria-label={`Triage for ${site.site_id}`}>
                          <span
                            aria-hidden="true"
                            className={`cn-tab-indicator absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md ${
                              t === 'physical_change_confirmed' ? 'bg-tier-a/18' : t === 'not_construction' ? 'bg-danger/18' : 'bg-raised-2'
                            }`}
                            style={{ transform: `translateX(${['pending', 'physical_change_confirmed', 'not_construction'].indexOf(t) * 100}%)`, transition: 'transform 380ms var(--ease), background-color 380ms var(--ease)' }}
                          />
                          {(
                            [
                              ['pending', 'Pending'],
                              ['physical_change_confirmed', 'Change confirmed'],
                              ['not_construction', 'Not construction'],
                            ] as [Triage, string][]
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              aria-pressed={t === val}
                              onClick={() => setTriageFor(site.site_id, val)}
                              className={`relative z-[1] rounded-md px-1 py-1 text-[12px] font-medium ${
                                t === val
                                  ? val === 'physical_change_confirmed'
                                    ? 'text-tier-a-ink'
                                    : val === 'not_construction'
                                      ? 'text-danger-ink'
                                      : 'text-ink'
                                  : 'text-ink-3 hover:text-ink-2'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  {topSites.length === 0 && (
                    <div className="p-6 text-center text-[14px] text-ink-3">No candidate sites at the current threshold.</div>
                  )}
                </div>
              </div>
            ) : activeTab === 'queue' ? (
              <div className={`${BODY_ANIM} flex min-h-0 flex-1 flex-col`}>
                {/* Pinned Site Detail Inspector Card */}
                {selectedSite && (
                  <div className="shrink-0 border-b border-line bg-raised px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <TierKey tier={selectedSite.review_tier} />
                      <span className="font-mono text-[16px] font-semibold text-ink">{selectedSite.site_id}</span>
                      <span className="font-mono text-[13px] text-ink-4">#{selectedSite.priority_rank}</span>
                      <span
                        className="flex items-center gap-1.5 text-[13px] text-review"
                        title={`status = ${selectedSite.status}: physical change only, not a legal finding`}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-review" aria-hidden="true" />
                        Requires review
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setFlyToTarget({
                            lat: selectedSite.lat,
                            lon: selectedSite.lon,
                            zoom: imageryMode === 'esri_wayback' ? 17 : 16,
                            seq: Date.now(),
                          })
                        }
                        aria-label={`Zoom map to ${selectedSite.site_id}`}
                        title="Zoom the map to this site"
                        className="ml-auto flex h-7 w-7 items-center justify-center rounded-md border border-line bg-panel text-ink-2 hover:border-line-strong hover:text-ink"
                      >
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <p className="mt-0.5 text-[13px] text-ink-3">
                      {changeLabel(selectedSite.change_type)}, {(selectedSite.area_m2 / 10000).toFixed(2)} ha
                      <span className="text-ink-4">
                        {' '}
                        at <span className="font-mono">{selectedSite.lat.toFixed(5)}, {selectedSite.lon.toFixed(5)}</span>
                      </span>
                    </p>

                    <p className="mt-2 line-clamp-3 text-[14px] leading-snug text-ink-2" title={selectedSite.priority_reason}>
                      {selectedSite.priority_reason}
                    </p>

                    {/* Model scores, each on a 0 to 1 track */}
                    <div className="mt-2.5 grid grid-cols-3 gap-3">
                      {(
                        [
                          ['BTC-OSCD', selectedSite.mean_btc],
                          ['Field-likeness', selectedSite.ag_likelihood],
                          ['SWIR spectral', selectedSite.mean_spectral],
                        ] as [string, number][]
                      ).map(([lbl, v]) => (
                        <div key={lbl}>
                          <div className="flex items-baseline justify-between gap-1">
                            <span className="truncate text-[12px] text-ink-3">{lbl}</span>
                            <span className="font-mono text-[14px] font-semibold text-ink">{v.toFixed(2)}</span>
                          </div>
                          <div className="mt-1 h-[3px] rounded-full bg-line">
                            <div
                              className="h-full rounded-full bg-ink-2"
                              style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%`, transition: 'width 520ms var(--ease)' }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <details className="mt-2 text-[13px] text-ink-3">
                      <summary className="w-fit cursor-pointer select-none hover:text-ink-2">Full reason and score notes</summary>
                      <p className="mt-1.5 leading-relaxed text-ink-2">{selectedSite.priority_reason}</p>
                      <p className="mt-1.5 leading-relaxed">{selectedSite.evidence_note}</p>
                    </details>
                  </div>
                )}

                {/* Search, Filter & Sort Controls */}
                <div className="flex shrink-0 items-center gap-1.5 border-b border-line p-2.5">
                  <div className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-ink-4"
                      aria-hidden="true"
                    />
                    <input
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setVisibleCount(80);
                      }}
                      aria-label="Filter candidate sites"
                      placeholder="Search sites"
                      className="w-full rounded-lg border border-line bg-raised py-1.5 pr-2 pl-8 text-[14px] text-ink placeholder:text-ink-4 hover:border-line-strong"
                    />
                  </div>
                  <SelectMenu
                    variant="compact"
                    label="Filter by change type"
                    value={typeFilter}
                    buttonText={typeFilter === 'all' ? 'Type' : undefined}
                    onChange={(v) => {
                      setTypeFilter(v);
                      setVisibleCount(80);
                    }}
                    options={[
                      { value: 'all', label: 'All types' },
                      { value: 'building_footprint', label: 'Building' },
                      { value: 'paved_surface', label: 'Paved' },
                      { value: 'earthworks', label: 'Earthworks' },
                      { value: 'road', label: 'Road' },
                      { value: 'other', label: 'Other' },
                    ]}
                  />
                  <SelectMenu
                    variant="compact"
                    label="Filter by review tier"
                    value={tierFilter}
                    buttonText={tierFilter === 'all' ? 'Tier' : `Tier ${tierFilter}`}
                    onChange={(v) => {
                      setTierFilter(v);
                      setVisibleCount(80);
                    }}
                    options={[
                      { value: 'all', label: 'All tiers' },
                      { value: 'A', label: 'Tier A', sub: 'Review first' },
                      { value: 'B', label: 'Tier B', sub: 'Mixed signature' },
                      { value: 'C', label: 'Tier C', sub: 'Field-like, review last' },
                    ]}
                  />
                  <SelectMenu<'priority_rank' | 'area_m2' | 'mean_prob'>
                    variant="compact"
                    label="Sort review queue"
                    value={sortKey}
                    buttonText={`Sort: ${{ priority_rank: 'Rank', area_m2: 'Area', mean_prob: 'Score' }[sortKey]}`}
                    onChange={setSortKey}
                    options={[
                      { value: 'priority_rank', label: 'Rank' },
                      { value: 'area_m2', label: 'Area' },
                      { value: 'mean_prob', label: 'Score' },
                    ]}
                  />
                </div>

                {/* Paginated Review Queue List (fast DOM rendering) */}
                <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-line">
                  {filteredQueue.slice(0, visibleCount).map((site) => {
                    const active = site.site_id === selectedSiteId;
                    return (
                      <button
                        key={site.site_id}
                        type="button"
                        onClick={() => handleSelectSite(site.site_id)}
                        className={`w-full px-3 py-2 text-left ${
                          active
                            ? 'bg-raised-2 shadow-[inset_2px_0_0_var(--color-glint)]'
                            : 'hover:bg-raised'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <TierKey tier={site.review_tier} />
                          <span className="font-mono text-[14px] font-semibold text-ink">{site.site_id}</span>
                          <span className="font-mono text-[13px] text-ink-4">#{site.priority_rank}</span>
                          <span className="truncate text-[13px] text-ink-3">{changeLabel(site.change_type)}</span>
                          <span className="ml-auto shrink-0 font-mono text-[14px] font-medium text-ink-2">
                            {formatNumber(site.area_m2)} m²
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2 text-[13px] text-ink-3">
                          <span className="truncate">{site.priority_reason}</span>
                          <span className="shrink-0 font-mono text-ink-2">p={site.mean_prob.toFixed(2)}</span>
                        </div>
                      </button>
                    );
                  })}

                  {filteredQueue.length > visibleCount && (
                    <div className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((n) => n + 100)}
                        className="rounded-md border border-line bg-raised px-3 py-1.5 text-[14px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
                      >
                        Load more ({filteredQueue.length - visibleCount} remaining)
                      </button>
                    </div>
                  )}

                  {filteredQueue.length === 0 && (
                    <div className="p-6 text-center text-[14px] text-ink-3">
                      No post-MMU candidate sites match the current threshold or filter.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* 26-POINT DIAGNOSTIC PANEL */
              <div className={`${BODY_ANIM} flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5`}>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    ['Supported detections', summary?.diag_supported_detections ?? 0, 'text-tier-a'],
                    ['False positives', summary?.diag_false_positives ?? 0, 'text-danger'],
                    ['Missed changes', summary?.diag_missed_changes ?? 0, 'text-review'],
                    ['Correctly unchanged', summary?.diag_correctly_unchanged ?? 0, 'text-info'],
                    ['Uncertain cases (ref)', summary?.diag_uncertain_cases ?? 0, 'text-uncertain col-span-2'],
                  ].map(([label, val, cls]) => (
                    <div key={label as string} className={`cn-card rounded-lg p-2.5 ${cls as string}`}>
                      <div className="text-[13px] text-ink-3">{label as string}</div>
                      <div className="mt-0.5 font-mono text-[18px] font-semibold">{val as number}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-2.5 flex items-center justify-between rounded-lg border border-line bg-raised px-3 py-2 text-[14px]">
                  <span className="flex items-center gap-1.5 text-ink-2">
                    <CheckCircle2 className="h-4 w-4 text-tier-a" aria-hidden="true" />
                    Points checked
                  </span>
                  <span className="font-mono font-semibold text-tier-a">{summary?.diag_total ?? 0} / 26</span>
                </div>

                <div className="mt-2.5 rounded-lg border border-line bg-raised p-3 text-[14px] leading-relaxed text-ink-3">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-ink">
                    <Info className="h-3.5 w-3.5 text-glint-strong" aria-hidden="true" />
                    How this check works
                  </div>
                  <p>Report-only. Settings were tuned on 8 other points, never on these 26. Labels come from the imagery, not field visits.</p>
                </div>

                <div className="mt-3 divide-y divide-line rounded-lg border border-line bg-raised">
                  {(analysis?.validation_results ?? []).map((pt) => (
                    <button
                      key={pt.point_id}
                      type="button"
                      onClick={() => {
                        setFlyToTarget({
                          lat: pt.lat,
                          lon: pt.lon,
                          zoom: imageryMode === 'esri_wayback' ? 17 : 16,
                          seq: Date.now(),
                        });
                        fetchWaybackMeta(pt.lat, pt.lon);
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-[14px] hover:bg-raised-2"
                    >
                      <div>
                        <span className="font-mono font-semibold text-ink">{pt.point_id}</span>
                        <span className="ml-2 text-ink-3">{pt.suggested_label}</span>
                        <div className="font-mono text-[13px] text-ink-4">
                          {pt.model_output}
                          {pt.matched_site_id ? ` · ${pt.matched_site_id} (${pt.match_distance_m} m)` : ''}
                        </div>
                      </div>
                      <span className="rounded bg-panel px-2 py-0.5 text-[13px] text-ink-2">
                        {pt.category}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* Footer: legal notice and shortcuts */}
      <footer className="flex h-[28px] shrink-0 items-center justify-between gap-4 border-t border-line bg-void px-3.5 text-[13px] text-ink-3">
        <span className="min-w-0 truncate">{config.legal_notice}</span>
        <span className="hidden shrink-0 whitespace-nowrap font-mono text-[12px] text-ink-4 xl:inline">
          ↑/↓ navigate sites · ←/→ swipe · OSM: context only
        </span>
      </footer>

      {/* Walkthrough dialog */}
      {showDemoGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="demo-modal-title"
          className="cn-fade fixed inset-0 z-[1000] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="cn-pop w-full max-w-xl rounded-xl border border-line-strong bg-panel p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="demo-modal-title" className="text-[18px] font-semibold tracking-tight text-ink">
                Walkthrough: one minute through the tool
              </h2>
              <button
                type="button"
                aria-label="Close walkthrough"
                onClick={() => setShowDemoGuide(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 hover:bg-raised-2 hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <ol className="mt-3.5 space-y-2.5 text-[15px] leading-relaxed text-ink-2">
              <li>
                <strong className="text-ink">0–15s · Observed imagery &amp; KPIs:</strong> Show the KPI strip
                (<span className="font-mono">1,985</span> sites, <span className="font-mono">4,643.9 ha</span> in{' '}
                <span className="font-mono">EPSG:32642</span>) and drag the swipe bar across the observed{' '}
                <strong className="text-ink">10m S2</strong> 2023 vs. 2025 pair. The 2.5m layer is AI-enhanced, not
                observed.
              </li>
              <li>
                <strong className="text-ink">15–35s · Top 20:</strong> Open the <em>Top 20</em> tab. Each card has a
                before | after crop, tier badge and site-specific reason. Mark a few as <em>Change confirmed</em> or{' '}
                <em>Not construction</em>.
              </li>
              <li>
                <strong className="text-ink">35–50s · Crop false positives:</strong> In <em>Queue</em>, filter{' '}
                <em>Tier C</em> (probable harvested or fallow fields, ranked last) and move{' '}
                <em>Field-likeness penalty</em> or <em>Bare-soil filter</em>; polygons and KPIs update in a few
                seconds.
              </li>
              <li>
                <strong className="text-ink">50–60s · Export &amp; 26-Pt:</strong> Click{' '}
                <em>Export top 20 + triage (CSV)</em> (<code className="text-review">status</code> stays{' '}
                <code className="text-review">requires_review</code>), then show the <em>26-Pt</em> report-only check
                (<span className="font-mono">7 / 0 / 3 / 10 / 6</span>).
              </li>
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
