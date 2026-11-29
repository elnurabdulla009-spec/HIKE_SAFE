// Smoothly animates numbers towards new targets (ease-out), for the risk gauge and bars.
import { useEffect, useRef, useState } from 'react';

const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** Animates every key of `target` from its current value; missing keys count as 0. */
export function useTweenRecord(target: Record<string, number>, ms = 700): Record<string, number> {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  const signature = JSON.stringify(target);

  useEffect(() => {
    const from = current.current;
    const keys = [...new Set([...Object.keys(from), ...Object.keys(target)])];
    const start = Date.now();
    let frame = 0;
    const step = () => {
      const t = Math.min(1, (Date.now() - start) / ms);
      const e = easeOut(t);
      const next: Record<string, number> = {};
      for (const k of keys) next[k] = (from[k] ?? 0) + ((target[k] ?? 0) - (from[k] ?? 0)) * e;
      current.current = next;
      setValue(next);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // `signature` stands for `target`: restart only when the numbers change, not on every render.
  }, [signature, ms]);

  return value;
}

export function useTween(target: number, ms = 700): number {
  return useTweenRecord({ v: target }, ms).v ?? target;
}
