import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AnalyzeResponse, AppConfig, ReviewSite, Triage } from '../types';
import { VIZ } from '../brand';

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
type AuditData = Record<string, AuditK | unknown> & { note?: string };

interface Tip {
  x: number;
  y: number;
  body: React.ReactNode;
}
type ShowTip = (e: React.MouseEvent, body: React.ReactNode) => void;

const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const ha = (m2: number) => m2 / 10000;

const CAD_NAMES: Record<string, string> = {
  registered_building: 'Building parcel',
  registered_plot: 'Plot, no building',
  agricultural_parcel: 'Farmland parcel',
  mixed: 'Several parcels',
  no_parcel: 'No parcel',
};

const TRIAGE_NAMES: Record<Triage, string> = {
  physical_change_confirmed: 'Change confirmed',
  not_construction: 'Not construction',
  pending: 'Pending',
};

/** Width of an element, kept current, so SVG charts draw at real pixels (text never stretches). */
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

/* ------------------------------------------------------------------ */
/* Building blocks                                                      */
/* ------------------------------------------------------------------ */

const Card: React.FC<{
  title: string;
  note?: React.ReactNode;
  className?: string;
  table?: { head: string[]; rows: (string | number)[][] };
  children: React.ReactNode;
}> = ({ title, note, className = '', table, children }) => (
  <section className={`cn-card flex min-w-0 flex-col rounded-xl p-4 ${className}`}>
    <h3 className="font-display text-[14px] font-semibold text-ink">{title}</h3>
    {note && <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{note}</p>}
    <div className="mt-3 min-w-0 flex-1">{children}</div>
    {table && (
      <details className="mt-3 text-[11px] text-ink-3">
        <summary className="w-fit cursor-pointer select-none hover:text-ink-2">Data table</summary>
        <table className="mt-2 w-full border-collapse font-mono">
          <thead>
            <tr>
              {table.head.map((h) => (
                <th key={h} className="border-b border-line py-1 pr-2 text-left font-medium text-ink-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j} className="border-b border-line/60 py-1 pr-2">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    )}
  </section>
);

const Stat: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="cn-card rounded-xl px-4 py-3">
    <div className="text-[12px] text-ink-3">{label}</div>
    <div className="mt-1 font-display text-[26px] leading-none font-semibold text-ink tabular-nums">{value}</div>
    {sub && <div className="mt-1.5 text-[11px] text-ink-3">{sub}</div>}
  </div>
);

/** Horizontal bars in HTML: crisp text at any width, bars grow in from the baseline. */
const HBars: React.FC<{
  rows: { key: string; label: React.ReactNode; value: number; color?: string; tip: React.ReactNode }[];
  format: (v: number) => string;
  showTip: ShowTip;
  hideTip: () => void;
}> = ({ rows, format, showTip, hideTip }) => {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r, i) => (
        <div
          key={r.key}
          className="group grid grid-cols-[minmax(84px,auto)_1fr_auto] items-center gap-2.5 text-[12px]"
          onMouseMove={(e) => showTip(e, r.tip)}
          onMouseLeave={hideTip}
        >
          <span className="truncate text-ink-2">{r.label}</span>
          <span className="relative h-3.5">
            <span
              className="cn-bar absolute inset-y-0 left-0 rounded-r-[4px] transition-[filter] group-hover:brightness-125"
              style={{
                width: `${(r.value / max) * 100}%`,
                background: r.color ?? VIZ.series,
                animationDelay: `${i * 40}ms`,
              }}
            />
          </span>
          <span className="min-w-[56px] text-right font-mono text-ink">{format(r.value)}</span>
        </div>
      ))}
    </div>
  );
};

/** Part-to-whole as one tall segmented bar with a 2px gap between segments and direct labels. */
const SegBar: React.FC<{
  parts: { key: string; label: string; value: number; color: string }[];
  showTip: ShowTip;
  hideTip: () => void;
}> = ({ parts, showTip, hideTip }) => {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  return (
    <div>
      <div className="flex h-9 w-full gap-[2px] overflow-hidden rounded-[6px]">
        {parts
          .filter((p) => p.value > 0)
          .map((p) => (
            <div
              key={p.key}
              className="cn-seg h-full transition-[filter] hover:brightness-125"
              style={{ flexGrow: p.value, flexBasis: 0, background: p.color }}
              onMouseMove={(e) => showTip(e, <TipRow color={p.color} label={p.label} value={`${p.value} of ${total}`} />)}
              onMouseLeave={hideTip}
            />
          ))}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px] sm:grid-cols-3">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: p.color }} aria-hidden="true" />
            <span className="text-ink-2">{p.label}</span>
            <span className="ml-auto font-mono text-ink">{p.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const TipRow: React.FC<{ color?: string; label: string; value: string }> = ({ color, label, value }) => (
  <div className="flex items-center gap-2">
    {color && <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden="true" />}
    <span className="text-ink-2">{label}</span>
    <span className="ml-3 font-mono text-ink">{value}</span>
  </div>
);

/* ------------------------------------------------------------------ */
/* SVG charts                                                           */
/* ------------------------------------------------------------------ */

/** Column histogram (single series). */
const Columns: React.FC<{
  bins: { label: string; value: number; tip: React.ReactNode }[];
  height?: number;
  yLabel: string;
  showTip: ShowTip;
  hideTip: () => void;
}> = ({ bins, height = 180, yLabel, showTip, hideTip }) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 40, r: 6, t: 8, b: 26 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const max = Math.max(...bins.map((b) => b.value), 1);
  const ticks = niceTicks(max, 4);
  const top = ticks[ticks.length - 1];
  const bw = iw / bins.length;
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={yLabel}>
          {ticks.map((t) => {
            const y = pad.t + ih - (t / top) * ih;
            return (
              <g key={t}>
                <line x1={pad.l} x2={w - pad.r} y1={y} y2={y} stroke={VIZ.grid} />
                <text x={pad.l - 6} y={y + 3.5} textAnchor="end" className="fill-ink-4 text-[10px] tabular-nums">
                  {fmt(t)}
                </text>
              </g>
            );
          })}
          {bins.map((b, i) => {
            const h = (b.value / top) * ih;
            const x = pad.l + i * bw + 1; // 2px gap between columns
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
                {/* Hit target taller than the mark */}
                <rect x={x} y={pad.t} width={Math.max(bw - 2, 1)} height={ih} fill="transparent" />
                <path
                  d={roundedTop(x, pad.t + ih - h, Math.max(bw - 2, 1), h, 4)}
                  fill={hover === i ? VIZ.seriesHover : VIZ.series}
                  className="cn-col"
                  style={{ animationDelay: `${i * 30}ms` }}
                />
                <text
                  x={x + (bw - 2) / 2}
                  y={height - 9}
                  textAnchor="middle"
                  className="fill-ink-3 text-[10px] tabular-nums"
                >
                  {b.label}
                </text>
              </g>
            );
          })}
          <line x1={pad.l} x2={w - pad.r} y1={pad.t + ih} y2={pad.t + ih} stroke={VIZ.axis} />
        </svg>
      )}
    </div>
  );
};

/** Priority score against rank, with a crosshair tooltip and a tier strip underneath. */
const RankLine: React.FC<{ sites: ReviewSite[]; showTip: ShowTip; hideTip: () => void }> = ({ sites, showTip, hideTip }) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 210;
  const pad = { l: 40, r: 10, t: 10, b: 44 };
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
  const rankTicks = [1, ...niceTicks(n, 4).filter((t) => t > 1 && t <= n)];

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    const idx = Math.max(0, Math.min(n - 1, i));
    setHover(idx);
    const s = sites[idx];
    showTip(
      e,
      <div className="space-y-0.5">
        <div className="font-medium text-ink">
          #{s.priority_rank} {s.site_id}
        </div>
        <TipRow color={VIZ.tier[s.review_tier]} label={`Tier ${s.review_tier}`} value={`score ${s.priority_score.toFixed(3)}`} />
        <div className="text-ink-3">{fmt(ha(s.area_m2), 2)} ha, {s.change_type.replace('_', ' ')}</div>
      </div>
    );
  };

  return (
    <div ref={ref} className="w-full">
      {w > 0 && n > 0 && (
        <svg width={w} height={height} role="img" aria-label="Priority score by rank">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke={VIZ.grid} />
              <text x={pad.l - 6} y={y(t) + 3.5} textAnchor="end" className="fill-ink-4 text-[10px] tabular-nums">
                {t.toFixed(2)}
              </text>
            </g>
          ))}
          <path d={path} fill="none" stroke={VIZ.series} strokeWidth={2} strokeLinejoin="round" className="cn-draw" pathLength={1} />
          {/* Tier strip: one tick per site, coloured by tier */}
          {sites.map((s, i) =>
            i % step === 0 ? (
              <rect key={s.site_id} x={x(i)} y={pad.t + ih + 8} width={Math.max(iw / n, 1)} height={8} fill={VIZ.tier[s.review_tier]} />
            ) : null
          )}
          <text x={pad.l} y={pad.t + ih + 30} className="fill-ink-3 text-[10px]">
            Rank
          </text>
          {rankTicks.map((t) => (
            <text key={t} x={x(t - 1)} y={pad.t + ih + 30} textAnchor="middle" className="fill-ink-4 text-[10px] tabular-nums">
              {t === 1 ? '' : fmt(t)}
            </text>
          ))}
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + ih} stroke={VIZ.axis} />
              <circle cx={x(hover)} cy={y(sites[hover].priority_score)} r={4} fill={VIZ.seriesHover} stroke="#0c0f13" strokeWidth={2} />
            </g>
          )}
          <rect
            x={pad.l}
            y={pad.t}
            width={iw}
            height={ih + 18}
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

/** Evidence (y) against field-likeness (x), one small multiple per tier so colours never need telling apart. */
const TierScatter: React.FC<{
  sites: ReviewSite[];
  tier: 'A' | 'B' | 'C';
  yMin: number;
  showTip: ShowTip;
  hideTip: () => void;
}> = ({ sites, tier, yMin, showTip, hideTip }) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const height = 170;
  const pad = { l: 30, r: 6, t: 6, b: 22 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const color = VIZ.tier[tier];
  return (
    <div ref={ref} className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between text-[12px]">
        <span className="flex items-center gap-1.5 text-ink-2">
          <span className="h-2 w-2 rounded-full" style={{ background: color }} aria-hidden="true" />
          Tier {tier}
        </span>
        <span className="font-mono text-ink-3">{fmt(sites.length)} sites</span>
      </div>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={`Tier ${tier}: evidence against field-likeness`}>
          <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="none" stroke={VIZ.grid} />
          {[0.4, 0.6].map((c) => (
            <line key={c} x1={pad.l + c * iw} x2={pad.l + c * iw} y1={pad.t} y2={pad.t + ih} stroke={VIZ.grid} />
          ))}
          {sites.map((s) => (
            <circle
              key={s.site_id}
              cx={pad.l + Math.min(1, Math.max(0, s.ag_likelihood)) * iw}
              cy={pad.t + ih - ((Math.min(1, Math.max(yMin, s.mean_prob)) - yMin) / (1 - yMin)) * ih}
              r={2.2}
              fill={color}
              fillOpacity={0.55}
              onMouseMove={(e) =>
                showTip(
                  e,
                  <div className="space-y-0.5">
                    <div className="font-medium text-ink">
                      #{s.priority_rank} {s.site_id}
                    </div>
                    <TipRow label="Evidence" value={s.mean_prob.toFixed(2)} />
                    <TipRow label="Field-likeness" value={s.ag_likelihood.toFixed(2)} />
                  </div>
                )
              }
              onMouseLeave={hideTip}
            />
          ))}
          <text x={pad.l} y={height - 6} className="fill-ink-4 text-[10px]">0</text>
          <text x={pad.l + iw} y={height - 6} textAnchor="end" className="fill-ink-4 text-[10px]">field-like 1</text>
          <text x={pad.l - 5} y={pad.t + 8} textAnchor="end" className="fill-ink-4 text-[10px]">1</text>
          <text x={pad.l - 5} y={pad.t + ih} textAnchor="end" className="fill-ink-4 text-[10px]">{yMin.toFixed(1)}</text>
        </svg>
      )}
    </div>
  );
};

/** Strict precision at top-k with 95% Wilson intervals. */
const PrecisionDots: React.FC<{ rows: { k: number; p: number; lo: number; hi: number; d: AuditK }[]; showTip: ShowTip; hideTip: () => void }> = ({
  rows,
  showTip,
  hideTip,
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const height = 190;
  const pad = { l: 40, r: 16, t: 10, b: 26 };
  const iw = Math.max(0, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const y = (v: number) => pad.t + ih - v * ih;
  const x = (i: number) => pad.l + ((i + 0.5) / rows.length) * iw;
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label="Strict precision at top k">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke={VIZ.grid} />
              <text x={pad.l - 6} y={y(t) + 3.5} textAnchor="end" className="fill-ink-4 text-[10px] tabular-nums">
                {Math.round(t * 100)}%
              </text>
            </g>
          ))}
          {rows.map((r, i) => (
            <g
              key={r.k}
              onMouseMove={(e) =>
                showTip(
                  e,
                  <div className="space-y-0.5">
                    <div className="font-medium text-ink">Top {r.k}</div>
                    <TipRow label="Strict precision" value={`${Math.round(r.p * 100)}% (${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%)`} />
                    <TipRow label="Construction / uncertain / not" value={`${r.d.construction} / ${r.d.uncertain} / ${r.d.not_construction}`} />
                  </div>
                )
              }
              onMouseLeave={hideTip}
            >
              <rect x={x(i) - iw / rows.length / 2} y={pad.t} width={iw / rows.length} height={ih} fill="transparent" />
              <line x1={x(i)} x2={x(i)} y1={y(r.lo)} y2={y(r.hi)} stroke={VIZ.series} strokeWidth={2} strokeLinecap="round" />
              <circle cx={x(i)} cy={y(r.p)} r={5} fill={VIZ.seriesHover} stroke="#12161b" strokeWidth={2} />
              <text x={x(i) + 9} y={y(r.p) + 4} className="fill-ink text-[11px] font-semibold tabular-nums">
                {Math.round(r.p * 100)}%
              </text>
              <text x={x(i)} y={height - 8} textAnchor="middle" className="fill-ink-3 text-[11px]">
                Top {r.k}
              </text>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
};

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
/* Dashboard                                                            */
/* ------------------------------------------------------------------ */

const SIZE_EDGES = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];

export const Dashboard: React.FC<{
  config: AppConfig;
  analysis: AnalyzeResponse | null;
  triage: Record<string, Triage>;
  thresholdLabel: string;
  onOpenSite: (siteId: string) => void;
}> = ({ config, analysis, triage, thresholdLabel, onOpenSite }) => {
  const [tip, setTip] = useState<Tip | null>(null);
  const [audit, setAudit] = useState<AuditData | null>(null);

  useEffect(() => {
    fetch('/api/audit')
      .then((r) => (r.ok ? r.json() : null))
      .then(setAudit)
      .catch(() => setAudit(null));
  }, []);

  const showTip: ShowTip = (e, body) => setTip({ x: e.clientX, y: e.clientY, body });
  const hideTip = () => setTip(null);

  const sites = analysis?.review_queue ?? [];
  const summary = analysis?.summary;

  const d = useMemo(() => {
    const tiers = (['A', 'B', 'C'] as const).map((t) => {
      const s = sites.filter((x) => x.review_tier === t);
      return { tier: t, sites: s, count: s.length, area: s.reduce((a, x) => a + x.area_m2, 0) };
    });
    const sizeBins = SIZE_EDGES.map((lo, i) => {
      const hi = SIZE_EDGES[i + 1] ?? Infinity;
      const n = sites.filter((x) => ha(x.area_m2) >= lo && ha(x.area_m2) < hi).length;
      return { lo, hi, n };
    });
    const byKey = (key: (s: ReviewSite) => string) => {
      const m = new Map<string, { n: number; area: number }>();
      sites.forEach((s) => {
        const k = key(s);
        const v = m.get(k) ?? { n: 0, area: 0 };
        v.n += 1;
        v.area += s.area_m2;
        m.set(k, v);
      });
      return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
    };
    const types = byKey((s) => s.change_type.replace(/_/g, ' '));
    const cad = byKey((s) => (s.cad_class ? CAD_NAMES[s.cad_class] ?? s.cad_class : 'Not available'));
    const top20 = sites.slice(0, 20);
    const tri = (['physical_change_confirmed', 'not_construction', 'pending'] as Triage[]).map((k) => ({
      key: k,
      n: top20.filter((s) => (triage[s.site_id] ?? 'pending') === k).length,
    }));
    return { tiers, sizeBins, types, cad, tri, top20 };
  }, [sites, triage]);

  const auditRows = useMemo(() => {
    if (!audit) return [];
    return [10, 20, 30, 50]
      .map((k) => ({ k, d: audit[`top${k}`] as AuditK | undefined }))
      .filter((r): r is { k: number; d: AuditK } => !!r.d && typeof r.d === 'object' && 'precision_strict' in r.d)
      .map((r) => ({ k: r.k, d: r.d, p: r.d.precision_strict, lo: r.d.wilson95[0], hi: r.d.wilson95[1] }));
  }, [audit]);

  if (!analysis || !summary) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-ink-3" role="status">
        Waiting for the first analysis run…
      </div>
    );
  }

  const totalHa = summary.candidate_change_total_area_ha;
  // Evidence axis starts just below the weakest site, so the spread is visible
  const evidenceMin = Math.max(0, Math.floor(Math.min(...sites.map((s) => s.mean_prob), 1) * 10) / 10);
  const aoiHa = config.aoi_meta.aoi_area_km2 * 100;
  const tierA = d.tiers[0];
  const triaged = d.tri[0].n + d.tri[1].n;
  const positives = summary.diag_supported_detections + summary.diag_missed_changes;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[1400px] px-4 py-5 sm:px-6">
        <header className="cn-reveal-down flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-[22px] font-semibold text-ink">Queue overview</h2>
            <p className="mt-1 max-w-[72ch] text-[13px] text-ink-3">
              {config.pilot_area}, {config.period_1} to {config.period_2}. Figures follow the current settings ({thresholdLabel}).
              Physical change only; every site stays <code>requires_review</code>.
            </p>
          </div>
        </header>

        {/* Headline numbers */}
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Sites in the queue" value={fmt(summary.candidate_change_sites_count)} sub={`MMU ${fmt(analysis.params.mmu_m2)} m²`} />
          <Stat label="Area flagged" value={`${fmt(totalHa, 0)} ha`} sub={`${fmt((totalHa / aoiHa) * 100, 1)}% of the ${fmt(config.aoi_meta.aoi_area_km2, 0)} km² AOI`} />
          <Stat label="Tier A, review first" value={fmt(tierA.count)} sub={`${fmt((tierA.count / Math.max(sites.length, 1)) * 100, 0)}% of sites`} />
          <Stat label="Top 20 triaged" value={`${triaged} / ${d.top20.length}`} sub={`${d.tri[0].n} confirmed, ${d.tri[1].n} not construction`} />
          <Stat
            label="26-point check"
            value={`${summary.diag_supported_detections} / ${positives}`}
            sub={`changes found, ${summary.diag_false_positives} false positives`}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-12">
          <Card
            title="Review tiers"
            note="How the queue splits between likely construction (A), mixed (B) and field-like signatures (C)."
            className="lg:col-span-5"
            table={{ head: ['Tier', 'Sites', 'Area (ha)'], rows: d.tiers.map((t) => [t.tier, t.count, fmt(ha(t.area), 1)]) }}
          >
            <div className="grid gap-5">
              <div>
                <div className="mb-2 text-[12px] text-ink-3">Sites</div>
                <HBars
                  rows={d.tiers.map((t) => ({
                    key: t.tier,
                    label: `Tier ${t.tier}`,
                    value: t.count,
                    color: VIZ.tier[t.tier],
                    tip: <TipRow color={VIZ.tier[t.tier]} label={`Tier ${t.tier}`} value={`${fmt(t.count)} sites`} />,
                  }))}
                  format={(v) => fmt(v)}
                  showTip={showTip}
                  hideTip={hideTip}
                />
              </div>
              <div>
                <div className="mb-2 text-[12px] text-ink-3">Area, ha</div>
                <HBars
                  rows={d.tiers.map((t) => ({
                    key: t.tier,
                    label: `Tier ${t.tier}`,
                    value: ha(t.area),
                    color: VIZ.tier[t.tier],
                    tip: <TipRow color={VIZ.tier[t.tier]} label={`Tier ${t.tier}`} value={`${fmt(ha(t.area), 1)} ha`} />,
                  }))}
                  format={(v) => fmt(v, 0)}
                  showTip={showTip}
                  hideTip={hideTip}
                />
              </div>
            </div>
          </Card>

          <Card
            title="Priority score down the queue"
            note="Score of every site in rank order; the strip underneath shows each site's tier. Hover to read a site."
            className="lg:col-span-7"
          >
            <RankLine sites={sites} showTip={showTip} hideTip={hideTip} />
          </Card>

          <Card
            title="Evidence against field-likeness"
            note="Each dot is a site. Up means stronger change evidence (axis starts at the weakest site); right means more like a harvested or ploughed field. Lines mark the tier cut-offs at 0.40 and 0.60."
            className="lg:col-span-12"
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {d.tiers.map((t) => (
                <TierScatter key={t.tier} tier={t.tier} sites={t.sites} yMin={evidenceMin} showTip={showTip} hideTip={hideTip} />
              ))}
            </div>
          </Card>

          <Card
            title="Site size"
            note="Number of sites by footprint area. Most of the queue is small; very large sites have review sub-zones."
            className="lg:col-span-6"
            table={{
              head: ['Area (ha)', 'Sites'],
              rows: d.sizeBins.map((b) => [Number.isFinite(b.hi) ? `${b.lo}–${b.hi}` : `${b.lo}+`, b.n]),
            }}
          >
            <Columns
              yLabel="Sites by area"
              bins={d.sizeBins.map((b) => {
                const label = Number.isFinite(b.hi) ? `${b.lo}` : `${b.lo}+`;
                const range = Number.isFinite(b.hi) ? `${b.lo}–${b.hi} ha` : `${b.lo} ha or more`;
                return { label, value: b.n, tip: <TipRow label={range} value={`${fmt(b.n)} sites`} /> };
              })}
              showTip={showTip}
              hideTip={hideTip}
            />
            <div className="mt-1 text-right text-[10px] text-ink-4">lower bound of each bin, ha</div>
          </Card>

          <Card
            title="Change type"
            note="The engine's description of each site's surface change."
            className="lg:col-span-3"
            table={{ head: ['Type', 'Sites', 'Area (ha)'], rows: d.types.map(([k, v]) => [k, v.n, fmt(ha(v.area), 1)]) }}
          >
            <HBars
              rows={d.types.map(([k, v]) => ({
                key: k,
                label: <span className="capitalize">{k}</span>,
                value: v.n,
                tip: <TipRow label={k} value={`${fmt(v.n)} sites, ${fmt(ha(v.area), 0)} ha`} />,
              }))}
              format={(v) => fmt(v)}
              showTip={showTip}
              hideTip={hideTip}
            />
          </Card>

          <Card
            title="Cadastre context"
            note="Parcel under each footprint in the Dec 2026 cadastre snapshot. Context only, not a legal status."
            className="lg:col-span-3"
            table={{ head: ['Parcel', 'Sites', 'Area (ha)'], rows: d.cad.map(([k, v]) => [k, v.n, fmt(ha(v.area), 1)]) }}
          >
            <HBars
              rows={d.cad.map(([k, v]) => ({
                key: k,
                label: k,
                value: v.n,
                tip: <TipRow label={k} value={`${fmt(v.n)} sites, ${fmt(ha(v.area), 0)} ha`} />,
              }))}
              format={(v) => fmt(v)}
              showTip={showTip}
              hideTip={hideTip}
            />
          </Card>

          <Card
            title="26-point self-check"
            note="Report-only check against image-derived reference points; never used for tuning."
            className="lg:col-span-4"
          >
            <SegBar
              parts={(Object.keys(VIZ.diag) as (keyof typeof VIZ.diag)[]).map((k) => ({
                key: k,
                label: k,
                color: VIZ.diag[k],
                value:
                  k === 'Supported detections'
                    ? summary.diag_supported_detections
                    : k === 'Correctly unchanged'
                      ? summary.diag_correctly_unchanged
                      : k === 'Missed changes'
                        ? summary.diag_missed_changes
                        : k === 'Uncertain cases'
                          ? summary.diag_uncertain_cases
                          : summary.diag_false_positives,
              }))}
              showTip={showTip}
              hideTip={hideTip}
            />
          </Card>

          <Card
            title="Top-20 triage"
            note="Your decisions on the Monday-morning list, stored in this browser."
            className="lg:col-span-4"
          >
            <SegBar
              parts={d.tri.map((t) => ({ key: t.key, label: TRIAGE_NAMES[t.key], value: t.n, color: VIZ.triage[t.key] }))}
              showTip={showTip}
              hideTip={hideTip}
            />
            {d.top20[0] && (
              <button
                type="button"
                onClick={() => onOpenSite(d.top20.find((s) => (triage[s.site_id] ?? 'pending') === 'pending')?.site_id ?? d.top20[0].site_id)}
                className="mt-4 w-full rounded-md border border-line bg-panel py-1.5 text-[12px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
              >
                Open the next pending site on the map
              </button>
            )}
          </Card>

          <Card
            title="Precision of the ranked queue"
            note={
              <>
                Share of the top k sites that are construction, with 95% intervals. Measured once on the default queue
                with AI visual labels at 10 m, not expert labels.
              </>
            }
            className="lg:col-span-4"
            table={
              auditRows.length
                ? {
                    head: ['Top k', 'Strict', '95% interval', 'C / U / N'],
                    rows: auditRows.map((r) => [
                      r.k,
                      `${Math.round(r.p * 100)}%`,
                      `${Math.round(r.lo * 100)}–${Math.round(r.hi * 100)}%`,
                      `${r.d.construction} / ${r.d.uncertain} / ${r.d.not_construction}`,
                    ]),
                  }
                : undefined
            }
          >
            {auditRows.length ? (
              <PrecisionDots rows={auditRows} showTip={showTip} hideTip={hideTip} />
            ) : (
              <p className="text-[12px] text-ink-3">Audit file not found (audit/precision_at_k_spring.json).</p>
            )}
          </Card>
        </div>
      </div>

      {tip && (
        <div
          className="pointer-events-none fixed z-[1200] max-w-[280px] rounded-lg border border-line-strong bg-panel/95 px-2.5 py-2 text-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.5)] backdrop-blur"
          style={{
            left: Math.min(tip.x + 14, window.innerWidth - 290),
            top: tip.y + 14,
          }}
          role="tooltip"
        >
          {tip.body}
        </div>
      )}
    </div>
  );
};
