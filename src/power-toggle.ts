// Self-centering power command and sensitivity settings for the game.
export type ToggleDirection = -1 | 0 | 1;
export type Sensitivity = number;
export const SENS_LIMITS = { min: 50, max: 200, default: 100 };
export function normalizeSensitivity(value: unknown, legacyLow=50, legacyHigh=200): Sensitivity {
  if (value === 'low') return legacyLow;
  if (value === 'high') return legacyHigh;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 100;
  return Math.max(50, Math.min(200, Math.round(value)));
}
export function sensitivityGain(value: Sensitivity): number {
  return normalizeSensitivity(value) / 100;
}
export function toggleDirection(fractionFromTop: number): ToggleDirection {
  return fractionFromTop < 0.38 ? 1 : fractionFromTop > 0.62 ? -1 : 0;
}
export function stepThrottle(power: number, direction: ToggleDirection, dt: number, rate = 0.34): number {
  return Math.min(1, Math.max(0, power + direction * rate * Math.max(0, dt)));
}
