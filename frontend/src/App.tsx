import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Info,
  LayoutDashboard,
  Map as MapIcon,
  MapPin,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Search,
  SlidersHorizontal,
  CirclePlay,
  X,
} from 'lucide-react';
import { ScoreHistogram } from './components/ScoreHistogram';
import { SwipeMap } from './components/SwipeMap';
import { Dashboard } from './components/Dashboard';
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

const TIER_STYLE: Record<'A' | 'B' | 'C', string> = {
  A: 'border-tier-a/40 bg-tier-a/12 text-tier-a-ink',
  B: 'border-review/40 bg-review/12 text-review',
  C: 'border-ink-4/50 bg-raised-2 text-ink-3',
};
const TIER_HELP: Record<'A' | 'B' | 'C', string> = {
  A: 'Tier A: non-field signature (not stubble or plowed ground); review first',
  B: 'Tier B: mixed signature; could be bare ground or stubble',
  C: 'Tier C: field-like signature (probable harvest, fallow or plowing); review last',
};
const CAD_LABEL: Record<string, { text: string; help: string; cls: string }> = {
  registered_building: { text: 'Cadastre: building', help: 'Footprint lies on a registered building parcel in the Dec-2026 national cadastre snapshot (registered later than the imagery; legal status at construction time is not established)', cls: 'border-cadastre/40 bg-cadastre/10 text-cadastre-ink' },
  registered_plot: { text: 'Cadastre: plot', help: 'Footprint lies on a registered plot without a building record', cls: 'border-cadastre/30 bg-cadastre/8 text-cadastre-ink' },
  agricultural_parcel: { text: 'Cadastre: farmland', help: 'Footprint lies on a registered agricultural parcel with no building record; field-like unless imagery shows structures', cls: 'border-ink-4/50 bg-raised-2 text-ink-3' },
  mixed: { text: 'Cadastre: mixed', help: 'Footprint straddles several registered parcels', cls: 'border-ink-4/50 bg-raised-2 text-ink-3' },
  no_parcel: { text: 'Cadastre: no parcel', help: 'No registered parcel under the footprint in the Dec-2026 cadastre snapshot', cls: 'border-review/40 bg-review/10 text-review' },
};
const TRIAGE_KEY = 'ccrq.triage.v1';

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}


function formatNumber(n: number, digits = 0): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

// Counts a KPI from its previous value to the new one, so a re-run reads as a change, not a flicker.
function useCountUp(target: number | undefined, durationMs = 600): number | undefined {
  const [shown, setShown] = useState<number | undefined>(target);
  const fromRef = useRef<number | undefined>(target);
  useEffect(() => {
    if (target === undefined) return;
    const from = fromRef.current ?? 0;
    fromRef.current = target;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || from === target) {
      setShown(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / durationMs);
      const eased = 1 - Math.pow(1 - k, 3);
      setShown(from + (target - from) * eased);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return shown;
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
          <p className="mt-2.5 text-[13px] leading-relaxed text-ink-3">{setupError}</p>
          <pre className="mt-4 overflow-x-auto rounded-lg border border-line bg-void p-3 font-mono text-[12px] text-glint-strong">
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
          <span className="font-display text-[12px] font-medium tracking-[0.3em] text-ink">COSMONOVA</span>
          <span className="text-[12px] text-ink-3">Loading the New Tashkent review queue…</span>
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
          <span className="hidden h-5 w-px bg-line-strong 2xl:block" aria-hidden="true" />
          <h1 className="sr-only whitespace-nowrap text-[13px] font-medium text-ink-2 2xl:not-sr-only">{config.app_title}</h1>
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
                className={`relative z-[1] flex items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium ${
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
              ['esri_wayback', '0.3m Sub-Meter', 'Verified 0.31-0.50m Esri Wayback (2023 vs 2025)'],
              ['sen2sr_2_5m', '2.5m AI-SR', 'AI-enhanced from 10 m Sentinel-2 (SEN2SRLite). Not an observation: fine detail is model-generated.'],
              ['s2_10m', '10m S2 (observed)', 'Native Copernicus Sentinel-2B L2A, 10 m. This is the data the detections are computed from.'],
            ] as [ImageryMode, string, string][]
          ).map(([mode, label, tip]) => (
            <button
              key={mode}
              type="button"
              title={tip}
              aria-pressed={imageryMode === mode}
              onClick={() => setImageryMode(mode)}
              className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-medium ${
                imageryMode === mode
                  ? 'bg-raised-2 text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  : 'text-ink-3 hover:text-ink-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Inline Tabular KPI Telemetry Strip */}
        <div className="hidden shrink-0 items-center gap-3 whitespace-nowrap rounded-lg border border-line bg-panel px-3 py-1.5 lg:flex">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[11px] text-ink-3">Sites</span>
            <span className="font-mono text-[13px] font-semibold text-review">
              {shownSites !== undefined ? formatNumber(Math.round(shownSites)) : '—'}
            </span>
          </div>
          <div className="h-3.5 w-px bg-line" aria-hidden="true" />
          <div className="flex items-baseline gap-1.5">
            <span className="text-[11px] text-ink-3">Area</span>
            <span className="font-mono text-[13px] font-semibold text-ink">
              {shownArea !== undefined ? `${formatNumber(shownArea, 1)} ha` : '—'}
            </span>
          </div>
          <div className="h-3.5 w-px bg-line" aria-hidden="true" />
          <div className="flex items-baseline gap-1.5">
            <span className="text-[11px] text-ink-3">MMU</span>
            <span className="font-mono text-[12px] text-ink-2">
              {formatNumber(params.mmu_m2)} m² · p≥{params.prob_threshold.toFixed(2)}
            </span>
          </div>
          <div className="h-3.5 w-px bg-line" aria-hidden="true" />
          <div className="flex items-center gap-1.5 font-mono text-[11px]" title="26-Point Self-Diagnostic Check">
            <span className="text-tier-a">SD:{summary?.diag_supported_detections ?? 0}</span>
            <span className="text-danger">FP:{summary?.diag_false_positives ?? 0}</span>
            <span className="text-review">MC:{summary?.diag_missed_changes ?? 0}</span>
            <span className="text-info">CU:{summary?.diag_correctly_unchanged ?? 0}</span>
            <span className="text-uncertain">UC:{summary?.diag_uncertain_cases ?? 0}</span>
          </div>
        </div>

        {/* Panel toggles and walkthrough */}
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setLeftOpen((v) => !v)}
            aria-label={leftOpen ? 'Collapse controls rail' : 'Expand controls rail'}
            aria-pressed={leftOpen}
            className={`flex h-8 w-8 items-center justify-center rounded-md border ${
              leftOpen
                ? 'border-line-strong bg-raised text-ink'
                : 'border-line bg-panel text-ink-3 hover:text-ink'
            }`}
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setRightOpen((v) => !v)}
            aria-label={rightOpen ? 'Collapse review queue drawer' : 'Expand review queue drawer'}
            aria-pressed={rightOpen}
            className={`flex h-8 w-8 items-center justify-center rounded-md border ${
              rightOpen
                ? 'border-line-strong bg-raised text-ink'
                : 'border-line bg-panel text-ink-3 hover:text-ink'
            }`}
          >
            <PanelRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowDemoGuide(true)}
            aria-label="Open the walkthrough"
            className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-line bg-panel px-3 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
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
              thresholdLabel={`threshold ${params.prob_threshold.toFixed(2)}, MMU ${formatNumber(params.mmu_m2)} m²`}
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
          />

          {/* Left controls panel, floats over the map */}
          {leftOpen ? (
            <aside
              aria-label="Segmentation and map controls"
              className={`cn-panel cn-reveal-left ${booted ? '' : 'cn-delay-1'} absolute top-3 bottom-3 left-3 z-[540] flex w-[280px] flex-col gap-3 overflow-y-auto rounded-xl p-3`}
            >
              {/* Live Segmentation Engine */}
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-glint-strong" aria-hidden="true" />
                    Detection settings
                  </span>
                  <span className="font-mono text-[11px] text-ink-3">
                    {loading ? 'updating…' : latencyMs !== null ? `${latencyMs} ms` : ''}
                  </span>
                </div>

                <label htmlFor="model-select" className="block text-[11px] font-medium text-ink-3">
                  Model
                </label>
                <select
                  id="model-select"
                  value={params.model_mode}
                  onChange={(e) => setParams({ ...params, model_mode: e.target.value as ModelMode })}
                  className="mt-1 w-full rounded-md border border-line bg-raised px-2.5 py-1.5 text-[12px] text-ink hover:border-line-strong"
                >
                  {config.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>

                {/* Change threshold: set on the score distribution (drag, arrow keys or type a value) */}
                <div className="mt-3">
                  {analysis && (
                    <ScoreHistogram
                      bins={analysis.histogram}
                      threshold={params.prob_threshold}
                      onChange={(v) => setParams((prev) => (prev ? { ...prev, prob_threshold: v } : prev))}
                    />
                  )}
                </div>

                {/* Bare-Soil / Agriculture Suppression */}
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-[12px]">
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
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-[12px]">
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
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-[12px]">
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
                  <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-4">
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
                      className="flex items-center gap-1 text-[12px] font-medium text-ink-3 hover:text-ink"
                    >
                      {showAdvancedWeights ? (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Model blend weights
                    </button>
                    {showAdvancedWeights && (
                      <div className="mt-2 space-y-2 text-[11px]">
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
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-md border border-line bg-raised py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:bg-raised-2 hover:text-ink"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset to tuned defaults
                </button>
              </section>

              <div className="h-px bg-line" aria-hidden="true" />

              {/* Map layers */}
              <section>
                <div className="mb-2 text-[12px] font-semibold text-ink">Map layers</div>
                <div className="space-y-2 text-[12px]">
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
                <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-ink">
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
                      className="rounded-md border border-line bg-raised px-2 py-1.5 text-center text-[11px] font-medium text-ink-2 hover:border-line-strong hover:bg-raised-2 hover:text-ink"
                    >
                      {label}
                    </a>
                  ))}
                </div>
              </section>
            </aside>
          ) : (
            <button
              type="button"
              onClick={() => setLeftOpen(true)}
              className="cn-panel cn-fade absolute top-3 left-3 z-[540] flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium text-ink hover:border-line-strong"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-glint-strong" aria-hidden="true" />
              Controls
            </button>
          )}
        </main>

        {/* Right panel: review queue and 26-point check */}
        {rightOpen && (
          <aside
            aria-label="Review queue and diagnostic validation"
            className={`cn-reveal-right ${booted ? '' : 'cn-delay-2'} flex w-[368px] shrink-0 flex-col border-l border-line bg-panel`}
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
                    onClick={() => setActiveTab(tab)}
                    className={`relative z-[1] rounded-full py-1.5 text-[12px] font-medium ${
                      activeTab === tab ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>


            {activeTab === 'top20' ? (
              <div className="cn-fade flex min-h-0 flex-1 flex-col">
                <div className="shrink-0 border-b border-line p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[12px] font-semibold text-ink">Monday-morning list: top 20</div>
                    <button
                      type="button"
                      onClick={exportTriagedCsv}
                      className="cn-chrome flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-semibold"
                    >
                      <Download className="h-3 w-3" aria-hidden="true" />
                      Export top 20 + triage (CSV)
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-snug text-ink-3">
                    Physical change between {config.period_1} and {config.period_2} only. Not a legal finding. Triage is
                    stored in this browser and added to the CSV; the official <span className="font-mono">status</span>{' '}
                    stays <span className="font-mono">requires_review</span>. Triaged {triagedCount}/{topSites.length}.
                  </p>
                </div>
                <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
                  {topSites.map((site) => {
                    const t = triage[site.site_id] ?? 'pending';
                    const active = site.site_id === selectedSiteId;
                    return (
                      <div key={site.site_id} className={`p-2.5 ${active ? 'bg-raised-2 shadow-[inset_2px_0_0_var(--color-glint)]' : ''}`}>
                        <button type="button" onClick={() => handleSelectSite(site.site_id)} className="block w-full text-left">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[12px] text-ink-3">#{site.priority_rank}</span>
                              <span className="font-mono text-[12px] font-semibold text-ink">{site.site_id}</span>
                              <span
                                title={TIER_HELP[site.review_tier]}
                                className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${TIER_STYLE[site.review_tier]}`}
                              >
                                Tier {site.review_tier}
                              </span>
                              {site.cad_class && CAD_LABEL[site.cad_class] && (
                                <span
                                  title={CAD_LABEL[site.cad_class].help}
                                  className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${CAD_LABEL[site.cad_class].cls}`}
                                >
                                  {CAD_LABEL[site.cad_class].text}
                                </span>
                              )}
                              <span className="rounded bg-raised px-1.5 py-0.5 text-[10px] text-ink-3">
                                {site.change_type.replace('_', ' ')}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-ink-2">
                              {(site.area_m2 / 10000).toFixed(2)} ha
                            </span>
                          </div>
                          <img
                            src={`/api/thumb/${site.site_id}.png?v=${analysisVersion}`}
                            alt={`Sentinel-2 10 m before (2023) and after (2025) for ${site.site_id}`}
                            loading="lazy"
                            className="mt-1.5 w-full rounded border border-line bg-void"
                          />
                          <p className="mt-1.5 text-[11px] leading-snug text-ink-3">{site.priority_reason}</p>
                        </button>
                        <div className="mt-1.5 grid grid-cols-3 gap-1" role="group" aria-label={`Triage for ${site.site_id}`}>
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
                              className={`rounded-md border px-1 py-1 text-[10.5px] font-medium ${
                                t === val && val !== 'pending' ? 'cn-confirm ' : ''
                              }${
                                t === val
                                  ? val === 'physical_change_confirmed'
                                    ? 'border-tier-a/50 bg-tier-a/15 text-tier-a-ink'
                                    : val === 'not_construction'
                                      ? 'border-danger/50 bg-danger/15 text-danger-ink'
                                      : 'border-line-strong bg-raised-2 text-ink'
                                  : 'border-line bg-panel text-ink-3 hover:text-ink-2'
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
                    <div className="p-6 text-center text-[12px] text-ink-3">No candidate sites at the current threshold.</div>
                  )}
                </div>
              </div>
            ) : activeTab === 'queue' ? (
              <div className="cn-fade flex min-h-0 flex-1 flex-col">
                {/* Pinned Site Detail Inspector Card */}
                {selectedSite && (
                  <div className="shrink-0 border-b border-line bg-raised p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[14px] font-semibold text-ink">
                            {selectedSite.site_id}
                          </span>
                          <span className="rounded-full border border-review/35 bg-review/12 px-2 py-0.5 font-mono text-[11px] font-medium text-review">
                            {selectedSite.status}
                          </span>
                          <span className="rounded bg-raised-2 px-1.5 py-0.5 font-mono text-[11px] text-ink-3">
                            #{selectedSite.priority_rank}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-[11px] text-ink-3">
                          {selectedSite.lat.toFixed(5)}°N, {selectedSite.lon.toFixed(5)}°E ·{' '}
                          <span className="text-ink-2">
                            {formatNumber(selectedSite.area_m2)} m² ({(selectedSite.area_m2 / 10000).toFixed(2)} ha)
                          </span>
                        </div>
                      </div>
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
                        className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-panel text-ink-2 hover:border-glint hover:text-ink"
                      >
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <p className="mt-2.5 text-[12px] leading-relaxed text-ink-2">
                      {selectedSite.priority_reason}
                    </p>
                    <p className="mt-2 rounded-md border border-line bg-panel p-2 font-mono text-[11px] leading-relaxed text-ink-3">
                      {selectedSite.evidence_note}
                    </p>

                    <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
                      <div className="rounded-md border border-line bg-panel px-2 py-1.5">
                        <div className="text-[10px] text-ink-3">BTC-OSCD</div>
                        <div className="font-semibold text-ink">{selectedSite.mean_btc.toFixed(2)}</div>
                      </div>
                      <div className="rounded-md border border-line bg-panel px-2 py-1.5">
                        <div className="text-[10px] text-ink-3">Field-likeness</div>
                        <div className="font-semibold text-glint-strong">{selectedSite.ag_likelihood.toFixed(2)}</div>
                      </div>
                      <div className="rounded-md border border-line bg-panel px-2 py-1.5">
                        <div className="text-[10px] text-ink-3">SWIR Spec</div>
                        <div className="font-semibold text-tier-a">{selectedSite.mean_spectral.toFixed(2)}</div>
                      </div>
                    </div>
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
                      placeholder="Filter site ID or reason…"
                      className="w-full rounded-md border border-line bg-raised py-1.5 pr-2 pl-8 text-[12px] text-ink placeholder:text-ink-4 hover:border-line-strong"
                    />
                  </div>
                  <select
                    aria-label="Filter by change type"
                    value={typeFilter}
                    onChange={(e) => {
                      setTypeFilter(e.target.value);
                      setVisibleCount(80);
                    }}
                    className="rounded-md border border-line bg-raised px-2 py-1.5 text-[12px] text-ink-2"
                  >
                    <option value="all">All</option>
                    <option value="building_footprint">Building</option>
                    <option value="paved_surface">Paved</option>
                    <option value="earthworks">Earthworks</option>
                    <option value="road">Road</option>
                    <option value="other">Other</option>
                  </select>
                  <select
                    aria-label="Filter by review tier"
                    value={tierFilter}
                    onChange={(e) => {
                      setTierFilter(e.target.value);
                      setVisibleCount(80);
                    }}
                    className="rounded-md border border-line bg-raised px-2 py-1.5 text-[12px] text-ink-2"
                  >
                    <option value="all">Tier</option>
                    <option value="A">A</option>
                    <option value="B">B</option>
                    <option value="C">C</option>
                  </select>
                  <select
                    aria-label="Sort review queue"
                    value={sortKey}
                    onChange={(e) => setSortKey(e.target.value as 'priority_rank' | 'area_m2' | 'mean_prob')}
                    className="rounded-md border border-line bg-raised px-2 py-1.5 text-[12px] text-ink-2"
                  >
                    <option value="priority_rank">Rank</option>
                    <option value="area_m2">Area</option>
                    <option value="mean_prob">Score</option>
                  </select>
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
                        className={`w-full px-3.5 py-2.5 text-left ${
                          active
                            ? 'bg-raised-2 shadow-[inset_2px_0_0_var(--color-glint)]'
                            : 'hover:bg-raised'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[12px] text-ink-3">#{site.priority_rank}</span>
                            <span className="font-mono text-[12px] font-semibold text-ink">
                              {site.site_id}
                            </span>
                            <span className="rounded bg-raised px-1.5 py-0.5 text-[11px] text-ink-3">
                              {site.change_type.replace('_', ' ')}
                            </span>
                            <span
                              title={TIER_HELP[site.review_tier]}
                              className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${TIER_STYLE[site.review_tier]}`}
                            >
                              {site.review_tier}
                            </span>
                          </div>
                          <span className="font-mono text-[12px] font-medium text-ink-2">
                            {formatNumber(site.area_m2)} m²
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-3">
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
                        className="rounded-md border border-line bg-raised px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
                      >
                        Load more ({filteredQueue.length - visibleCount} remaining)
                      </button>
                    </div>
                  )}

                  {filteredQueue.length === 0 && (
                    <div className="p-6 text-center text-[12px] text-ink-3">
                      No post-MMU candidate sites match the current threshold or filter.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* 26-POINT DIAGNOSTIC PANEL */
              <div className="cn-fade flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5">
                <div className="grid grid-cols-2 gap-2">
                  {[
                    ['Supported detections', summary?.diag_supported_detections ?? 0, 'text-tier-a'],
                    ['False positives', summary?.diag_false_positives ?? 0, 'text-danger'],
                    ['Missed changes', summary?.diag_missed_changes ?? 0, 'text-review'],
                    ['Correctly unchanged', summary?.diag_correctly_unchanged ?? 0, 'text-info'],
                    ['Uncertain cases (ref)', summary?.diag_uncertain_cases ?? 0, 'text-uncertain col-span-2'],
                  ].map(([label, val, cls]) => (
                    <div key={label as string} className={`cn-card rounded-lg p-2.5 ${cls as string}`}>
                      <div className="text-[11px] text-ink-3">{label as string}</div>
                      <div className="mt-0.5 font-mono text-[18px] font-semibold">{val as number}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-2.5 flex items-center justify-between rounded-lg border border-line bg-raised px-3 py-2 text-[12px]">
                  <span className="flex items-center gap-1.5 text-ink-2">
                    <CheckCircle2 className="h-4 w-4 text-tier-a" aria-hidden="true" />
                    Points checked
                  </span>
                  <span className="font-mono font-semibold text-tier-a">{summary?.diag_total ?? 0} / 26</span>
                </div>

                <div className="mt-2.5 rounded-lg border border-line bg-raised p-3 text-[12px] leading-relaxed text-ink-3">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-ink">
                    <Info className="h-3.5 w-3.5 text-glint-strong" aria-hidden="true" />
                    How this check works
                  </div>
                  <p>
                    Defaults were tuned strictly on the 8 development points (
                    <code className="text-ink-2">dev_examples.gpkg</code>). All 26 validation points are
                    evaluated untouched via the inside-polygon or &le;10 m rule and measure agreement with
                    Sentinel-2B/Sentinel-1A image reference labels rather than field-verified ground truth.
                  </p>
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
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-[12px] hover:bg-raised-2"
                    >
                      <div>
                        <span className="font-mono font-semibold text-ink">{pt.point_id}</span>
                        <span className="ml-2 text-ink-3">{pt.suggested_label}</span>
                        <div className="font-mono text-[11px] text-ink-4">
                          {pt.model_output}
                          {pt.matched_site_id ? ` · ${pt.matched_site_id} (${pt.match_distance_m} m)` : ''}
                        </div>
                      </div>
                      <span className="rounded bg-panel px-2 py-0.5 text-[11px] text-ink-2">
                        {pt.category}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Footer: legal notice and shortcuts */}
      <footer className="flex h-[28px] shrink-0 items-center justify-between gap-4 border-t border-line bg-void px-3.5 text-[11px] text-ink-3">
        <span className="min-w-0 truncate">{config.legal_notice}</span>
        <span className="hidden shrink-0 whitespace-nowrap font-mono text-[10px] text-ink-4 xl:inline">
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
              <h2 id="demo-modal-title" className="text-[15px] font-semibold tracking-tight text-ink">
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
            <ol className="mt-3.5 space-y-2.5 text-[13px] leading-relaxed text-ink-2">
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
