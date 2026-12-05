import React, { useEffect, useRef, useState } from 'react';
import type { HistogramBin } from '../types';
import { C } from '../brand';

interface ScoreHistogramProps {
  bins: HistogramBin[];
  threshold: number;
  min?: number;
  max?: number;
  onChange?: (value: number) => void;
}

const W = 248;
const H = 56;

/**
 * Change-probability histogram that doubles as the threshold control:
 * drag or click on the chart, use the arrow keys on it, or type a value in the header.
 */
export const ScoreHistogram: React.FC<ScoreHistogramProps> = ({ bins, threshold, min = 0.15, max = 0.85, onChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [draft, setDraft] = useState(threshold.toFixed(2));

  useEffect(() => {
    setDraft(threshold.toFixed(2));
  }, [threshold]);

  if (!bins.length) return null;

  const clamp = (v: number) => Math.round(Math.min(max, Math.max(min, v)) * 100) / 100;
  const logCounts = bins.map((b) => Math.log1p(b.count));
  const maxVal = Math.max(...logCounts, 1);
  const barW = W / bins.length;
  const cutX = Math.max(0, Math.min(1, threshold)) * W;

  const valueFromPointer = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return threshold;
    return clamp((clientX - rect.left) / rect.width);
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!onChange) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    onChange(valueFromPointer(e.clientX));
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging || !onChange) return;
    onChange(valueFromPointer(e.clientX));
  };

  const endDrag = () => setDragging(false);

  const onKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (!onChange) return;
    const step = e.shiftKey ? 0.05 : 0.01;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(clamp(threshold - step));
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(clamp(threshold + step));
    else return;
    e.preventDefault();
  };

  const commitDraft = () => {
    const v = parseFloat(draft);
    if (Number.isFinite(v) && onChange) onChange(clamp(v));
    else setDraft(threshold.toFixed(2));
  };

  return (
    <div className="mt-2.5 rounded-lg border border-line bg-raised p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-3">
        <span>Score distribution</span>
        <label className="flex items-center gap-1.5">
          <span>Threshold</span>
          <input
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step={0.01}
            value={draft}
            disabled={!onChange}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            className="cn-number w-[52px] rounded-md border border-line bg-panel px-1.5 py-0.5 text-right font-mono text-[12px] font-semibold text-ink hover:border-line-strong focus:border-glint"
            aria-label="Change threshold"
          />
        </label>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className={`h-[56px] w-full touch-none overflow-visible ${onChange ? (dragging ? 'cursor-grabbing' : 'cursor-ew-resize') : ''}`}
        role="slider"
        tabIndex={onChange ? 0 : -1}
        aria-label="Change threshold on the score distribution"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={threshold}
        aria-valuetext={threshold.toFixed(2)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKeyDown}
      >
        {/* Allowed range */}
        <rect x={min * W} y={0} width={(max - min) * W} height={H} fill={C.ink} opacity={0.03} rx={2} />
        {bins.map((bin, idx) => {
          const barH = (logCounts[idx] / maxVal) * (H - 6);
          const mid = (bin.bin_start + bin.bin_end) / 2;
          const above = mid >= threshold;
          return (
            <rect
              key={bin.bin_start}
              x={idx * barW + 0.7}
              y={H - barH}
              width={Math.max(barW - 1.4, 1)}
              height={barH}
              rx={1.5}
              fill={above ? C.glint : C.lineStrong}
              opacity={above ? 0.95 : 0.75}
              style={{ transition: 'fill 160ms ease, opacity 160ms ease' }}
            >
              <title>
                {`${bin.bin_start.toFixed(2)}–${bin.bin_end.toFixed(2)}: ${bin.count.toLocaleString()} px`}
              </title>
            </rect>
          );
        })}
        <g
          style={{
            transform: `translateX(${cutX}px)`,
            transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <line x1={0} y1={0} x2={0} y2={H} stroke={C.ink} strokeWidth={1.4} strokeDasharray="3 2" />
          {/* Handle: same two-circle shape as the checkboxes */}
          <circle cx={0} cy={4} r={5} fill={C.void} stroke={C.ink} strokeWidth={1.4} />
          <circle cx={0} cy={4} r={2} fill={C.ink} />
        </g>
      </svg>
      <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-4">
        <span>0.00</span>
        <span>0.50</span>
        <span>1.00</span>
      </div>
    </div>
  );
};
