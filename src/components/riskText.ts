// Colours for risk levels and reasons (the words live in src/i18n/strings.ts).
import type { RiskLevel, RiskReason } from '../domain/types.ts';
import { colors } from './ui.tsx';

export const LEVEL_COLOR: Record<RiskLevel, string> = {
  LOW: colors.green,
  MEDIUM: colors.amber,
  HIGH: colors.orange,
  CRITICAL: colors.red,
};

/** Level bands of the score, matching levelFor() in src/domain/risk.ts. */
export const LEVEL_BANDS: { level: RiskLevel; from: number; to: number }[] = [
  { level: 'LOW', from: 0, to: 30 },
  { level: 'MEDIUM', from: 30, to: 55 },
  { level: 'HIGH', from: 55, to: 80 },
  { level: 'CRITICAL', from: 80, to: 100 },
];

/** Signals grouped by kind: time (oranges), movement (purple), GPS (grey), route (blues), battery, SOS. */
export const REASON_COLOR: Record<RiskReason, string> = {
  RETURN_APPROACHING: '#c0782b',
  LATE_PROJECTED: '#d08a3a',
  RETURN_OVERDUE: '#b3591c',
  LONG_STATIONARY: '#6b4fa0',
  GPS_UNKNOWN: '#5c6157',
  ROUTE_DEVIATION: '#1f6fb3',
  SEVERE_DEVIATION: '#174f80',
  LOW_BATTERY: '#8a5a00',
  MANUAL_SOS: colors.red,
};
