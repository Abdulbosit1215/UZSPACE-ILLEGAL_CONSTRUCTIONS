import React from 'react';
import type { HistogramBin } from '../types';
import { C } from '../brand';

interface ScoreHistogramProps {
  bins: HistogramBin[];
  threshold: number;
}

export const ScoreHistogram: React.FC<ScoreHistogramProps> = ({ bins, threshold }) => {
  if (!bins.length) return null;
  const logCounts = bins.map((b) => Math.log1p(b.count));
  const maxVal = Math.max(...logCounts, 1);
  const w = 248;
  const h = 56;
  const barW = w / bins.length;
  const cutX = Math.max(0, Math.min(1, threshold)) * w;

  return (
    <div className="mt-2.5 rounded-lg border border-line bg-raised p-2.5">
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-3">
        <span>AOI Score Distribution</span>
        <span className="font-mono font-medium text-ink-2">cut {threshold.toFixed(2)}</span>
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[56px] w-full overflow-visible"
        role="img"
        aria-label={`AOI change probability histogram with threshold at ${threshold.toFixed(2)}`}
      >
        {bins.map((bin, idx) => {
          const barH = (logCounts[idx] / maxVal) * (h - 6);
          const mid = (bin.bin_start + bin.bin_end) / 2;
          const above = mid >= threshold;
          return (
            <rect
              key={bin.bin_start}
              x={idx * barW + 0.7}
              y={h - barH}
              width={Math.max(barW - 1.4, 1)}
              height={barH}
              rx={1.5}
              fill={above ? C.glint : C.lineStrong}
              opacity={above ? 0.95 : 0.75}
            >
              <title>
                {`${bin.bin_start.toFixed(2)}–${bin.bin_end.toFixed(2)}: ${bin.count.toLocaleString()} px`}
              </title>
            </rect>
          );
        })}
        <line
          x1={cutX}
          y1={0}
          x2={cutX}
          y2={h}
          stroke={C.ink}
          strokeWidth={1.4}
          strokeDasharray="3 2"
        />
        <circle cx={cutX} cy={3} r={2.8} fill={C.glint} stroke={C.void} strokeWidth={1} />
      </svg>
      <div className="mt-1 flex justify-between font-mono text-[10px] text-ink-4">
        <span>0.00</span>
        <span>0.50</span>
        <span>1.00</span>
      </div>
    </div>
  );
};
