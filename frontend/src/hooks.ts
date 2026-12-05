import { useEffect, useRef, useState } from 'react';

// Counts a KPI from its previous value to the new one, so a re-run reads as a change, not a flicker.
export function useCountUp(target: number | undefined, durationMs = 800): number | undefined {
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
      const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      setShown(from + (target - from) * eased);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return shown;
}
