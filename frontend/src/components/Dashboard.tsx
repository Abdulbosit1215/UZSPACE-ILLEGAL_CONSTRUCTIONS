import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, MapPin, X } from 'lucide-react';
import type { AnalyzeResponse, AppConfig, ReviewSite, Triage } from '../types';
import { VIZ } from '../brand';
import { useCountUp } from '../hooks';

/* ------------------------------------------------------------------ */
/* Types and helpers                                                    */
/* ------------------------------------------------------------------ */

interface AuditK {
  construction: number;
  uncertain: number;
  not_construction: number;
  precision_strict: number;
  wilson95: [number, number];
  precision_excl_uncertain: number;
}
type AuditData = Record<string, unknown>;
type TierKey = 'A' | 'B' | 'C';
type TierFilter = 'all' | TierKey;
type ShowTip = (e: React.MouseEvent, body: React.ReactNode) => void;

const TIERS: TierKey[] = ['A', 'B', 'C'];
const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const ha = (m2: number) => m2 / 10000;
const pct = (v: number) => `${Math.round(v * 100)}%`;

const CAD_NAMES: Record<string, string> = {
  registered_building: 'Building parcel',
  registered_plot: 'Plot, no building',
  agricultural_parcel: 'Farmland',
  mixed: 'Several parcels',
  no_parcel: 'No parcel',
};

const TRIAGE_NAMES: Record<Triage, string> = {
  physical_change_confirmed: 'Confirmed',
  not_construction: 'Not construction',
  pending: 'Pending',
};

const TRIAGE_BADGE: Record<Triage, string> = {
  physical_change_confirmed: 'border-tier-a/40 bg-tier-a/12 text-tier-a-ink',
  not_construction: 'border-danger/40 bg-danger/12 text-danger-ink',
  pending: 'border-line-strong bg-raised-2 text-ink-2',
};

const TIER_BADGE: Record<TierKey, string> = {
  A: 'border-tier-a/40 bg-tier-a/12 text-tier-a-ink',
  B: 'border-review/40 bg-review/12 text-review',
  C: 'border-line-strong bg-raised-2 text-ink-3',
};

/** Width of an element, kept current, so SVG charts draw at real pixels and text never stretches. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setW(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    setW(Math.floor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceTicks(max: number, count: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/* ------------------------------------------------------------------ */
/* Building blocks                                                      */
/* ------------------------------------------------------------------ */

const Card: React.FC<{
  title: string;
  action?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
}> = ({ title, action, className = '', bodyClassName = '', children }) => (
  <section className={`cn-card cn-rise flex min-w-0 flex-col rounded-2xl ${className}`}>
    <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 px-5 pt-4">
      <h3 className="text-[17px] font-semibold text-ink">{title}</h3>
      {action}
    </header>
    <div className={`min-w-0 flex-1 px-5 pb-5 pt-3 ${bodyClassName}`}>{children}</div>
  </section>
);

/** Segmented pill buttons with a sliding indicator (same component language as the map view). */
function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const idx = Math.max(0, options.findIndex(([v]) => v === value));
  return (
    <div
      className="relative grid rounded-full border border-line bg-void p-0.5"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="group"
      aria-label={label}
    >
      <span
        aria-hidden="true"
        className="cn-tab-indicator absolute top-0.5 bottom-0.5 left-0.5 rounded-full bg-raised-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${idx * 100}%)` }}
      />
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={`relative z-[1] whitespace-nowrap rounded-full px-3.5 py-1 text-[13px] font-medium ${
            v === value ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
          }`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const TipRow: React.FC<{ color?: string; label: string; value: string }> = ({ color, label, value }) => (
  <div className="flex items-center gap-2">
    {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden="true" />}
    <span className="text-ink-2">{label}</span>
    <span className="ml-3 font-mono text-ink">{value}</span>
  </div>
);

/** Small area sparkline for KPI cards. */
const Sparkline: React.FC<{ values: number[]; color?: string; id: string }> = ({ values, color = VIZ.series, id }) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const h = 44;
  const max = Math.max(...values, 1e-9);
  const min = Math.min(...values, 0);
  const x = (i: number) => (i / Math.max(values.length - 1, 1)) * w;
  const y = (v: number) => h - 3 - ((v - min) / (max - min || 1)) * (h - 8);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return (
    <div ref={ref} className="h-11 w-full">
      {w > 0 && values.length > 1 && (
        <svg width={w} height={h} aria-hidden="true">
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={`${line}L${w},${h}L0,${h}Z`} fill={`url(#spark-${id})`} className="cn-fade" />
          <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" pathLength={1} className="cn-draw" />
        </svg>
      )}
    </div>
  );
};

/** Ring with one arc per part and a small gap between arcs. */
const Ring: React.FC<{ parts: { key: string; value: number; color: string }[]; size?: number; children?: React.ReactNode }> = ({
  parts,
  size = 92,
  children,
}) => {
  const r = size / 2 - 7;
  const c = 2 * Math.PI * r;
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const gap = parts.filter((p) => p.value > 0).length > 1 ? 4 : 0;
  let offset = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={VIZ.grid} strokeWidth={8} />
        {parts.map((p) => {
          const len = Math.max(0, (p.value / total) * c - gap);
          const el = (
            <circle
              key={p.key}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={p.color}
              strokeWidth={8}
              strokeDasharray={`${len} ${c - len}`}
              strokeDashoffset={-offset}
              className="cn-ring-arc"
            />
          );
          offset += (p.value / total) * c;
          return el;
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
};

const KpiCard: React.FC<{ label: string; value: string; children?: React.ReactNode }> = ({ label, value, children }) => (
  <div className="cn-card cn-rise flex min-w-0 flex-col justify-between gap-3 rounded-2xl p-5">
    <div className="min-w-0">
      <div className="text-[14px] text-ink-3">{label}</div>
      <div className="mt-1 text-[30px] leading-tight font-bold text-ink tabular-nums">{value}</div>
    </div>
    {children}
  </div>
);

/* ------------------------------------------------------------------ */
/* Charts                                                               */
/* ------------------------------------------------------------------ */

/** Priority score against rank with a crosshair tooltip and a tier strip underneath. */
const RankLine: React.FC<{ sites: ReviewSite[]; highlight: TierFilter; showTip: ShowTip; hideTip: () => void }> = ({
  sites,
  highlight,
  showTip,
  hideTip,
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 260;
  const pad = { l: 44, r: 10, t: 10, b: 48 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const n = sites.length;
  const x = (i: number) => pad.l + (n <= 1 ? 0 : (i / (n - 1)) * iw);
  const y = (v: number) => pad.t + ih - v * ih;
  const step = Math.max(1, Math.floor(n / Math.max(iw, 1)));
  const path = useMemo(() => {
    let d = '';
    for (let i = 0; i < n; i += step) d += `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(sites[i].priority_score).toFixed(1)}`;
    if (n > 1) d += `L${x(n - 1).toFixed(1)},${y(sites[n - 1].priority_score).toFixed(1)}`;
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sites, w]);
  const rankTicks = niceTicks(n, 4).filter((t) => t >= 1 && t <= n);

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const idx = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
    setHover(idx);
    const s = sites[idx];
    showTip(
      e,
      <div className="space-y-1">
        <div className="font-semibold text-ink">
          #{s.priority_rank} {s.site_id}
        </div>
        <TipRow color={VIZ.tier[s.review_tier]} label={`Tier ${s.review_tier}`} value={s.priority_score.toFixed(3)} />
        <div className="text-ink-3">
          {fmt(ha(s.area_m2), 2)} ha, {s.change_type.replace(/_/g, ' ')}
        </div>
      </div>
    );
  };

  return (
    <div ref={ref} className="w-full">
      {w > 0 && n > 0 && (
        <svg width={w} height={height} role="img" aria-label="Priority score by rank">
          <defs>
            <linearGradient id="rank-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={VIZ.series} stopOpacity={0.18} />
              <stop offset="100%" stopColor={VIZ.series} stopOpacity={0} />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke={VIZ.grid} />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="fill-ink-4 text-[12px] tabular-nums">
                {t.toFixed(2)}
              </text>
            </g>
          ))}
          <path d={`${path}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill="url(#rank-fill)" className="cn-fade" />
          <path d={path} fill="none" stroke={VIZ.series} strokeWidth={2} strokeLinejoin="round" className="cn-draw" pathLength={1} />
          {sites.map((s, i) =>
            i % step === 0 ? (
              <rect
                key={s.site_id}
                x={x(i)}
                y={pad.t + ih + 10}
                width={Math.max(iw / n, 1)}
                height={10}
                fill={VIZ.tier[s.review_tier]}
                opacity={highlight === 'all' || highlight === s.review_tier ? 1 : 0.15}
                style={{ transition: 'opacity 360ms var(--ease)' }}
              />
            ) : null
          )}
          {rankTicks.map((t) => (
            <text key={t} x={x(t - 1)} y={pad.t + ih + 38} textAnchor="middle" className="fill-ink-4 text-[12px] tabular-nums">
              #{fmt(t)}
            </text>
          ))}
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} stroke={VIZ.axis} />
              <circle cx={x(hover)} cy={y(sites[hover].priority_score)} r={5} fill={VIZ.seriesHover} stroke="#12161b" strokeWidth={2} />
            </g>
          )}
          <rect
            x={pad.l}
            y={pad.t}
            width={iw}
            height={ih + 22}
            fill="transparent"
            onMouseMove={onMove}
            onMouseLeave={() => {
              setHover(null);
              hideTip();
            }}
          />
        </svg>
      )}
    </div>
  );
};

/**
 * Evidence (y) against field-likeness (x). Tier is defined by field-likeness, so the tiers sit in
 * labelled bands along x: position carries tier as well as colour.
 */
const EvidenceScatter: React.FC<{ sites: ReviewSite[]; highlight: TierFilter; showTip: ShowTip; hideTip: () => void }> = ({
  sites,
  highlight,
  showTip,
  hideTip,
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const height = 320;
  const pad = { l: 44, r: 10, t: 30, b: 34 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const yMin = Math.max(0, Math.floor(Math.min(...sites.map((s) => s.mean_prob), 1) * 10) / 10);
  const x = (v: number) => pad.l + Math.min(1, Math.max(0, v)) * iw;
  const y = (v: number) => pad.t + ih - ((Math.min(1, Math.max(yMin, v)) - yMin) / (1 - yMin || 1)) * ih;
  const bands: { t: TierKey; from: number; to: number }[] = [
    { t: 'A', from: 0, to: 0.4 },
    { t: 'B', from: 0.4, to: 0.6 },
    { t: 'C', from: 0.6, to: 1 },
  ];
  const yTicks = [yMin, (yMin + 1) / 2, 1];
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label="Change evidence against field-likeness, by tier">
          {bands.map((b) => (
            <g key={b.t}>
              <rect
                x={x(b.from)}
                y={pad.t}
                width={x(b.to) - x(b.from)}
                height={ih}
                fill={VIZ.tier[b.t]}
                opacity={highlight === b.t ? 0.08 : 0.025}
                style={{ transition: 'opacity 360ms var(--ease)' }}
              />
              <text x={(x(b.from) + x(b.to)) / 2} y={pad.t - 10} textAnchor="middle" className="fill-ink-3 text-[13px] font-semibold">
                Tier {b.t}
              </text>
            </g>
          ))}
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke={VIZ.grid} />
              <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="fill-ink-4 text-[12px] tabular-nums">
                {t.toFixed(2)}
              </text>
            </g>
          ))}
          {[0.4, 0.6].map((c) => (
            <line key={c} x1={x(c)} x2={x(c)} y1={pad.t} y2={pad.t + ih} stroke={VIZ.axis} />
          ))}
          {sites.map((s) => {
            const on = highlight === 'all' || highlight === s.review_tier;
            return (
              <circle
                key={s.site_id}
                cx={x(s.ag_likelihood)}
                cy={y(s.mean_prob)}
                r={on ? 2.6 : 2}
                fill={VIZ.tier[s.review_tier]}
                fillOpacity={on ? 0.6 : 0.08}
                style={{ transition: 'fill-opacity 360ms var(--ease), r 360ms var(--ease)' }}
                onMouseMove={(e) =>
                  showTip(
                    e,
                    <div className="space-y-1">
                      <div className="font-semibold text-ink">
                        #{s.priority_rank} {s.site_id}
                      </div>
                      <TipRow label="Evidence" value={s.mean_prob.toFixed(2)} />
                      <TipRow label="Field-likeness" value={s.ag_likelihood.toFixed(2)} />
                    </div>
                  )
                }
                onMouseLeave={hideTip}
              />
            );
          })}
          <text x={pad.l} y={height - 8} className="fill-ink-4 text-[12px]">
            Not field-like
          </text>
          <text x={w - pad.r} y={height - 8} textAnchor="end" className="fill-ink-4 text-[12px]">
            Field-like
          </text>
        </svg>
      )}
    </div>
  );
};

/** Column histogram, single series. */
const Columns: React.FC<{ bins: { label: string; value: number; tip: React.ReactNode }[]; showTip: ShowTip; hideTip: () => void }> = ({
  bins,
  showTip,
  hideTip,
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 220;
  const pad = { l: 40, r: 4, t: 8, b: 28 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const ticks = niceTicks(Math.max(...bins.map((b) => b.value), 1), 4);
  const top = ticks[ticks.length - 1];
  const bw = iw / bins.length;
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label="Sites by footprint area">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={pad.t + ih - (t / top) * ih} y2={pad.t + ih - (t / top) * ih} stroke={VIZ.grid} />
              <text x={pad.l - 8} y={pad.t + ih - (t / top) * ih + 4} textAnchor="end" className="fill-ink-4 text-[12px] tabular-nums">
                {fmt(t)}
              </text>
            </g>
          ))}
          {bins.map((b, i) => {
            const h = (b.value / top) * ih;
            const bx = pad.l + i * bw + 1;
            const bwi = Math.max(bw - 2, 1);
            return (
              <g
                key={b.label}
                onMouseMove={(e) => {
                  setHover(i);
                  showTip(e, b.tip);
                }}
                onMouseLeave={() => {
                  setHover(null);
                  hideTip();
                }}
              >
                <rect x={bx} y={pad.t} width={bwi} height={ih} fill="transparent" />
                <path
                  d={roundedTop(bx, pad.t + ih - h, bwi, h, 4)}
                  fill={hover === i ? VIZ.seriesHover : VIZ.series}
                  className="cn-col"
                  style={{ animationDelay: `${i * 40}ms` }}
                />
                <text x={bx + bwi / 2} y={height - 8} textAnchor="middle" className="fill-ink-3 text-[12px] tabular-nums">
                  {b.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};

/** Ranked horizontal bars as HTML so labels stay crisp. */
const HBars: React.FC<{
  rows: { key: string; label: string; value: number; share: number; tip: React.ReactNode }[];
  showTip: ShowTip;
  hideTip: () => void;
}> = ({ rows, showTip, hideTip }) => {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="flex flex-col gap-4">
      {rows.map((r, i) => (
        <li key={r.key} className="group" onMouseMove={(e) => showTip(e, r.tip)} onMouseLeave={hideTip}>
          <div className="flex items-baseline justify-between gap-3 text-[14px]">
            <span className="truncate text-ink-2 first-letter:uppercase">{r.label}</span>
            <span className="font-mono text-ink">
              {fmt(r.value)} <span className="text-ink-4">{pct(r.share)}</span>
            </span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised-2">
            <div
              className="cn-bar h-full rounded-full group-hover:brightness-125"
              style={{ width: `${(r.value / max) * 100}%`, background: VIZ.series, animationDelay: `${i * 60}ms` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
};

/* ------------------------------------------------------------------ */
/* Dashboard                                                            */
/* ------------------------------------------------------------------ */

const SIZE_EDGES = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const PAGE = 6;
type SortKey = 'priority_rank' | 'area_m2' | 'mean_prob';
type KOption = '10' | '20' | '30' | '50';

export const Dashboard: React.FC<{
  config: AppConfig;
  analysis: AnalyzeResponse | null;
  triage: Record<string, Triage>;
  exportCsvUrl: string;
  onTriage: (siteId: string, value: Triage) => void;
  onOpenSite: (siteId: string) => void;
}> = ({ config, analysis, triage, exportCsvUrl, onTriage, onOpenSite }) => {
  const [tip, setTip] = useState<{ x: number; y: number; body: React.ReactNode } | null>(null);
  const [audit, setAudit] = useState<AuditData | null>(null);
  const [rankTier, setRankTier] = useState<TierFilter>('all');
  const [scatterTier, setScatterTier] = useState<TierFilter>('all');
  const [precisionK, setPrecisionK] = useState<KOption>('20');
  const [tableTier, setTableTier] = useState<TierFilter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'priority_rank', dir: 1 });
  const [page, setPage] = useState(0);

  useEffect(() => {
    fetch('/api/audit')
      .then((r) => (r.ok ? r.json() : null))
      .then(setAudit)
      .catch(() => setAudit(null));
  }, []);

  const showTip: ShowTip = (e, body) => setTip({ x: e.clientX, y: e.clientY, body });
  const hideTip = () => setTip(null);

  const sites = useMemo(() => analysis?.review_queue ?? [], [analysis]);
  const summary = analysis?.summary;

  const d = useMemo(() => {
    const tiers = TIERS.map((t) => {
      const s = sites.filter((x) => x.review_tier === t);
      return { tier: t, count: s.length, area: s.reduce((a, x) => a + x.area_m2, 0) };
    });
    const sizeBins = SIZE_EDGES.map((lo, i) => {
      const hi = SIZE_EDGES[i + 1] ?? Infinity;
      return { lo, hi, n: sites.filter((x) => ha(x.area_m2) >= lo && ha(x.area_m2) < hi).length };
    });
    const group = (key: (s: ReviewSite) => string) => {
      const m = new Map<string, number>();
      sites.forEach((s) => m.set(key(s), (m.get(key(s)) ?? 0) + 1));
      return [...m.entries()].sort((a, b) => b[1] - a[1]);
    };
    const types = group((s) => s.change_type.replace(/_/g, ' '));
    const cad = group((s) => (s.cad_class ? CAD_NAMES[s.cad_class] ?? s.cad_class : 'Not available'));
    // Cumulative area down the queue, sampled to about 40 points, for the area sparkline
    let acc = 0;
    const cum = sites.map((s) => (acc += s.area_m2));
    const stride = Math.max(1, Math.floor(cum.length / 40));
    const cumArea = cum.filter((_, i) => i % stride === 0 || i === cum.length - 1).map(ha);
    const top20 = sites.slice(0, 20);
    const triageCounts = (['physical_change_confirmed', 'not_construction', 'pending'] as Triage[]).map((k) => ({
      key: k,
      n: top20.filter((s) => (triage[s.site_id] ?? 'pending') === k).length,
    }));
    const nextUp = top20.filter((s) => (triage[s.site_id] ?? 'pending') === 'pending').slice(0, 5);
    const meanEvidence = sites.length ? sites.reduce((a, s) => a + s.mean_prob, 0) / sites.length : 0;
    const large = sites.filter((s) => ha(s.area_m2) >= 20).length;
    return { tiers, sizeBins, types, cad, cumArea, top20, triageCounts, nextUp, meanEvidence, large };
  }, [sites, triage]);

  const auditRows = useMemo(() => {
    if (!audit) return [];
    return (['10', '20', '30', '50'] as KOption[])
      .map((k) => ({ k, d: audit[`top${k}`] as AuditK | undefined }))
      .filter((r): r is { k: KOption; d: AuditK } => !!r.d && typeof r.d === 'object' && 'precision_strict' in r.d);
  }, [audit]);

  const tableRows = useMemo(() => {
    const rows = sites.filter((s) => tableTier === 'all' || s.review_tier === tableTier);
    return [...rows].sort((a, b) => (a[sort.key] - b[sort.key]) * sort.dir);
  }, [sites, tableTier, sort]);

  useEffect(() => setPage(0), [tableTier, sort, analysis]);

  const current = auditRows.find((r) => r.k === precisionK)?.d;
  const shownSites = useCountUp(summary?.candidate_change_sites_count);
  const shownArea = useCountUp(summary?.candidate_change_total_area_ha);
  const shownPrecision = useCountUp(current ? current.precision_strict * 100 : undefined);

  if (!analysis || !summary) {
    return (
      <div className="flex h-full items-center justify-center text-[15px] text-ink-3" role="status">
        Waiting for the first analysis run…
      </div>
    );
  }

  const triaged = d.triageCounts[0].n + d.triageCounts[1].n;
  const pages = Math.max(1, Math.ceil(tableRows.length / PAGE));
  const pageRows = tableRows.slice(page * PAGE, page * PAGE + PAGE);
  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === 'priority_rank' ? 1 : -1 }));
  const sortMark = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? '↑' : '↓') : '');
  const tierOptions: [TierFilter, string][] = [
    ['all', 'All'],
    ['A', 'A'],
    ['B', 'B'],
    ['C', 'C'],
  ];
  const diagValue = (k: keyof typeof VIZ.diag) =>
    k === 'Supported detections'
      ? summary.diag_supported_detections
      : k === 'Correctly unchanged'
        ? summary.diag_correctly_unchanged
        : k === 'Missed changes'
          ? summary.diag_missed_changes
          : k === 'Uncertain cases'
            ? summary.diag_uncertain_cases
            : summary.diag_false_positives;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[1560px] px-4 py-6 sm:px-6">
        <div className="cn-rise mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[26px] font-bold text-ink">Dashboard</h2>
            <p className="mt-0.5 text-[15px] text-ink-3">
              {config.period_1} to {config.period_2}, {fmt(config.aoi_meta.aoi_area_km2, 0)} km²
            </p>
          </div>
          <a href={exportCsvUrl} className="cn-chrome flex items-center gap-2 rounded-lg px-4 py-2 text-[14px] font-semibold">
            <Download className="h-4 w-4" aria-hidden="true" />
            Export queue CSV
          </a>
        </div>

        <div className="cn-stagger grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-12">
          {/* KPI row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:col-span-2 xl:col-span-9 xl:grid-cols-4">
            <KpiCard label="Sites in queue" value={fmt(Math.round(shownSites ?? 0))}>
              <Sparkline id="sites" values={d.sizeBins.map((b) => b.n)} />
            </KpiCard>

            <div className="cn-card cn-rise flex items-center gap-4 rounded-2xl p-5">
              <Ring parts={d.tiers.map((t) => ({ key: t.tier, value: t.count, color: VIZ.tier[t.tier] }))}>
                <span className="text-[20px] leading-none font-bold text-ink tabular-nums">{fmt(d.tiers[0].count)}</span>
                <span className="mt-1 text-[12px] text-ink-3">Tier A</span>
              </Ring>
              <ul className="min-w-0 flex-1 space-y-1.5 text-[14px]">
                {d.tiers.map((t) => (
                  <li key={t.tier} className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: VIZ.tier[t.tier] }} aria-hidden="true" />
                    <span className="text-ink-2">Tier {t.tier}</span>
                    <span className="ml-auto pl-2 font-mono text-ink">{fmt(t.count)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <KpiCard label="Area flagged" value={`${fmt(shownArea ?? 0, 0)} ha`}>
              <Sparkline id="area" values={d.cumArea} />
            </KpiCard>

            <KpiCard label="Top 20 triaged" value={`${triaged} / ${d.top20.length}`}>
              <div>
                <div className="flex justify-between text-[13px] text-ink-3">
                  <span>{d.triageCounts[0].n} confirmed</span>
                  <span>{d.triageCounts[1].n} not construction</span>
                </div>
                <div className="mt-2 flex h-2 gap-[2px] overflow-hidden rounded-full bg-raised-2">
                  {d.triageCounts.slice(0, 2).map((t) => (
                    <span
                      key={t.key}
                      className="h-full"
                      style={{
                        width: `${(t.n / Math.max(d.top20.length, 1)) * 100}%`,
                        background: VIZ.triage[t.key],
                        transition: 'width 480ms var(--ease)',
                      }}
                    />
                  ))}
                </div>
              </div>
            </KpiCard>
          </div>

          {/* Precision: tall card on the right */}
          <Card title="Precision" className="md:col-span-2 xl:col-span-3 xl:row-span-2">
            {current ? (
              <div className="flex h-full flex-col">
                <div className="text-center">
                  <div className="text-[48px] leading-none font-bold text-ink tabular-nums">{Math.round(shownPrecision ?? 0)}%</div>
                  <div className="mt-2 text-[14px] text-ink-3">
                    of the top {precisionK} are construction ({pct(current.wilson95[0])}–{pct(current.wilson95[1])})
                  </div>
                </div>
                <div className="mt-5 flex justify-center">
                  <Segmented
                    label="Top k"
                    value={precisionK}
                    onChange={setPrecisionK}
                    options={auditRows.map((r) => [r.k, `Top ${r.k}`] as [KOption, string])}
                  />
                </div>
                <ul className="mt-6 space-y-3">
                  {(
                    [
                      ['Construction', current.construction, VIZ.diag['Supported detections']],
                      ['Uncertain', current.uncertain, VIZ.diag['Uncertain cases']],
                      ['Not construction', current.not_construction, VIZ.diag['False positives']],
                    ] as [string, number, string][]
                  ).map(([label, n, color]) => {
                    const total = current.construction + current.uncertain + current.not_construction || 1;
                    return (
                      <li key={label}>
                        <div className="flex justify-between text-[14px]">
                          <span className="text-ink-2">{label}</span>
                          <span className="font-mono text-ink">{n}</span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raised-2">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${(n / total) * 100}%`, background: color, transition: 'width 480ms var(--ease)' }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-auto pt-6 text-[13px] text-ink-4">Default queue, AI visual labels at 10 m (not expert labels).</p>
              </div>
            ) : (
              <p className="text-[14px] text-ink-3">Audit file not found.</p>
            )}
          </Card>

          {/* Priority score down the queue */}
          <Card
            title="Priority score down the queue"
            className="md:col-span-2 xl:col-span-5"
            bodyClassName="!pb-0"
            action={<Segmented label="Highlight tier" value={rankTier} onChange={setRankTier} options={tierOptions} />}
          >
            <RankLine sites={sites} highlight={rankTier} showTip={showTip} hideTip={hideTip} />
            <div className="-mx-5 mt-2 grid grid-cols-2 border-t border-line sm:grid-cols-4">
              {(
                [
                  [fmt(sites.length), 'Sites'],
                  [d.meanEvidence.toFixed(2), 'Mean evidence'],
                  [fmt(d.large), 'Sites ≥ 20 ha'],
                  [fmt(analysis.params.mmu_m2), 'MMU, m²'],
                ] as [string, string][]
              ).map(([v, l], i) => (
                <div key={l} className={`px-4 py-4 text-center ${i ? 'border-l border-line' : ''}`}>
                  <div className="text-[18px] font-semibold text-ink tabular-nums">{v}</div>
                  <div className="text-[13px] text-ink-3">{l}</div>
                </div>
              ))}
            </div>
          </Card>

          {/* Review next: the to-do list */}
          <Card
            title="Review next"
            className="md:col-span-2 xl:col-span-4"
            bodyClassName="!px-0"
            action={<span className="text-[14px] text-ink-3">{d.top20.length - triaged} pending</span>}
          >
            {d.nextUp.length === 0 ? (
              <p className="px-5 text-[15px] text-ink-2">All top-20 sites are triaged.</p>
            ) : (
              <ul className="divide-y divide-line">
                {d.nextUp.map((s) => (
                  <li key={s.site_id} className="cn-row flex items-center gap-3 px-5 py-3">
                    <span className="w-8 text-[14px] text-ink-4 tabular-nums">#{s.priority_rank}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[15px] font-semibold text-ink">{s.site_id}</span>
                        <span className={`rounded-full border px-2 py-px text-[12px] ${TIER_BADGE[s.review_tier]}`}>{s.review_tier}</span>
                      </div>
                      <div className="truncate text-[13px] text-ink-3">
                        <span className="capitalize">{s.change_type.replace(/_/g, ' ')}</span>, {fmt(ha(s.area_m2), 1)} ha
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenSite(s.site_id)}
                      aria-label={`Open ${s.site_id} on the map`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-ink-3 hover:border-line-strong hover:text-ink"
                    >
                      <MapPin className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onTriage(s.site_id, 'physical_change_confirmed')}
                      aria-label={`Mark ${s.site_id} as change confirmed`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-tier-a/30 bg-tier-a/10 text-tier-a-ink hover:bg-tier-a/20"
                    >
                      <Check className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onTriage(s.site_id, 'not_construction')}
                      aria-label={`Mark ${s.site_id} as not construction`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-danger/30 bg-danger/10 text-danger-ink hover:bg-danger/20"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Review queue table */}
          <Card
            title="Review queue"
            className="md:col-span-2 xl:col-span-7"
            bodyClassName="!px-0 !pb-3"
            action={<Segmented label="Filter by tier" value={tableTier} onChange={setTableTier} options={tierOptions} />}
          >
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-[14px]">
                <thead>
                  <tr className="bg-raised-2/60 text-left text-ink-2">
                    <th className="py-3 pl-5 pr-3 font-semibold">
                      <button type="button" onClick={() => sortBy('priority_rank')} className="hover:text-ink">
                        Site {sortMark('priority_rank')}
                      </button>
                    </th>
                    <th className="px-3 py-3 font-semibold">Type</th>
                    <th className="px-3 py-3 font-semibold">
                      <button type="button" onClick={() => sortBy('mean_prob')} className="hover:text-ink">
                        Evidence {sortMark('mean_prob')}
                      </button>
                    </th>
                    <th className="px-3 py-3 font-semibold">Tier</th>
                    <th className="px-3 py-3 font-semibold">Triage</th>
                    <th className="py-3 pl-3 pr-5 text-right font-semibold">
                      <button type="button" onClick={() => sortBy('area_m2')} className="hover:text-ink">
                        Area {sortMark('area_m2')}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody key={`${page}-${tableTier}-${sort.key}-${sort.dir}`} className="cn-fade">
                  {pageRows.map((s) => {
                    const t = triage[s.site_id] ?? 'pending';
                    return (
                      <tr
                        key={s.site_id}
                        onClick={() => onOpenSite(s.site_id)}
                        className="cursor-pointer border-b border-line/70 last:border-0 hover:bg-raised-2/50"
                      >
                        <td className="py-3 pl-5 pr-3">
                          <span className="mr-2 text-ink-4 tabular-nums">#{s.priority_rank}</span>
                          <span className="font-semibold text-ink">{s.site_id}</span>
                        </td>
                        <td className="px-3 py-3 capitalize text-ink-2">{s.change_type.replace(/_/g, ' ')}</td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-raised-2">
                              <div className="h-full rounded-full" style={{ width: pct(s.mean_prob), background: VIZ.series }} />
                            </div>
                            <span className="font-mono text-ink-2">{pct(s.mean_prob)}</span>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`rounded-full border px-2.5 py-0.5 text-[13px] ${TIER_BADGE[s.review_tier]}`}>Tier {s.review_tier}</span>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`rounded-md border px-2.5 py-0.5 text-[13px] ${TRIAGE_BADGE[t]}`}>{TRIAGE_NAMES[t]}</span>
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right font-mono text-ink">{fmt(ha(s.area_m2), 2)} ha</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between px-5 pt-3 text-[14px] text-ink-3">
              <span>
                {fmt(page * PAGE + 1)}–{fmt(Math.min(tableRows.length, (page + 1) * PAGE))} of {fmt(tableRows.length)}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded-lg border border-line px-3 py-1 text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="px-2 tabular-nums text-ink-2">
                  {page + 1} / {pages}
                </span>
                <button
                  type="button"
                  disabled={page >= pages - 1}
                  onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                  className="rounded-lg border border-line px-3 py-1 text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </Card>

          {/* 26-point check */}
          <Card title="26-point check" className="md:col-span-2 xl:col-span-5">
            <div className="flex flex-wrap items-center gap-6">
              <Ring
                size={132}
                parts={(Object.keys(VIZ.diag) as (keyof typeof VIZ.diag)[]).map((k) => ({ key: k, color: VIZ.diag[k], value: diagValue(k) }))}
              >
                <span className="text-[26px] leading-none font-bold text-ink tabular-nums">
                  {summary.diag_supported_detections}/{summary.diag_supported_detections + summary.diag_missed_changes}
                </span>
                <span className="mt-1 text-[12px] text-ink-3">changes found</span>
              </Ring>
              <ul className="min-w-[200px] flex-1 space-y-2.5 text-[14px]">
                {(Object.keys(VIZ.diag) as (keyof typeof VIZ.diag)[]).map((k) => (
                  <li key={k} className="flex items-center gap-2.5">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: VIZ.diag[k] }} aria-hidden="true" />
                    <span className="truncate text-ink-2">{k}</span>
                    <span className="ml-auto font-mono text-ink">{diagValue(k)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Card>

          {/* Evidence vs field-likeness, with cadastre context on the side */}
          <section className="cn-card cn-rise grid min-w-0 grid-cols-1 overflow-hidden rounded-2xl md:col-span-2 lg:grid-cols-[1fr_300px] xl:col-span-8">
            <div className="min-w-0">
              <header className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 px-5 pt-4">
                <h3 className="text-[17px] font-semibold text-ink">Evidence against field-likeness</h3>
                <Segmented label="Highlight tier" value={scatterTier} onChange={setScatterTier} options={tierOptions} />
              </header>
              <div className="px-5 pb-5 pt-3">
                <EvidenceScatter sites={sites} highlight={scatterTier} showTip={showTip} hideTip={hideTip} />
              </div>
            </div>
            <div className="border-t border-line p-5 lg:border-t-0 lg:border-l">
              <h3 className="mb-5 text-[17px] font-semibold text-ink">Cadastre context</h3>
              <HBars
                rows={d.cad.map(([k, v]) => ({
                  key: k,
                  label: k,
                  value: v,
                  share: v / Math.max(sites.length, 1),
                  tip: <TipRow label={k} value={`${fmt(v)} sites`} />,
                }))}
                showTip={showTip}
                hideTip={hideTip}
              />
            </div>
          </section>

          {/* Change type and site size */}
          <Card title="Change type" className="md:col-span-2 xl:col-span-4">
            <HBars
              rows={d.types.map(([k, v]) => ({
                key: k,
                label: k,
                value: v,
                share: v / Math.max(sites.length, 1),
                tip: <TipRow label={k} value={`${fmt(v)} sites`} />,
              }))}
              showTip={showTip}
              hideTip={hideTip}
            />
          </Card>

          <Card title="Site size, ha" className="md:col-span-2 xl:col-span-12">
            <Columns
              bins={d.sizeBins.map((b) => ({
                label: Number.isFinite(b.hi) ? `${b.lo}–${b.hi}` : `${b.lo}+`,
                value: b.n,
                tip: <TipRow label={Number.isFinite(b.hi) ? `${b.lo}–${b.hi} ha` : `${b.lo} ha or more`} value={`${fmt(b.n)} sites`} />,
              }))}
              showTip={showTip}
              hideTip={hideTip}
            />
          </Card>
        </div>
      </div>

      {tip && (
        <div
          className="pointer-events-none fixed z-[1200] max-w-[300px] rounded-xl border border-line-strong bg-panel/95 px-3 py-2.5 text-[13px] shadow-[0_10px_28px_rgba(0,0,0,0.5)] backdrop-blur"
          style={{ left: Math.min(tip.x + 16, window.innerWidth - 310), top: tip.y + 16 }}
          role="tooltip"
        >
          {tip.body}
        </div>
      )}
    </div>
  );
};
