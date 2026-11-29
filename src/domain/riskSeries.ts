// Risk over time: the same engine evaluated at many moments of the hike, for the risk chart.
// At each moment the engine only sees the GPS fixes recorded up to then (evaluateRisk ignores later ones).
import { evaluateRisk } from './risk.ts';
import type { RiskEvaluation, RiskInput } from './types.ts';

export type RiskPoint = Pick<RiskEvaluation, 'score' | 'level' | 'contributions'> & { t: number };

export function riskOverTime(input: Omit<RiskInput, 'now'>, from: number, to: number, steps = 48): RiskPoint[] {
  const out: RiskPoint[] = [];
  if (to <= from) return out;
  for (let i = 0; i <= steps; i++) {
    const t = from + ((to - from) * i) / steps;
    const r = evaluateRisk({ ...input, now: t });
    out.push({ t, score: r.score, level: r.level, contributions: r.contributions });
  }
  return out;
}
