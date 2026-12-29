// Device motion "tilt to steer" input for phones and foldables.
// The accelerometer gives the gravity direction in the device frame. We rotate
// that vector into the current screen axes, then measure two angles:
//   roll  = tilt around the screen's forward axis (left / right bank)
//   pitch = tilt around the screen's horizontal axis (top forward / back)
// Both are compared with the neutral pose captured at zero/calibration, so the
// controls feel the same in portrait, landscape and folded/unfolded positions.

export type TiltSensitivity = 'low' | 'standard' | 'high';

// Neutral hold pose saved by the player. Angles are in screen axes, so the
// screen angle is stored with them and a saved pose only applies when the
// screen is in the same orientation.
export interface TiltNeutralPoint { roll: number; pitch: number; angle: number; }

// Degrees of physical tilt needed for full deflection.
const SENS_DEG: Record<TiltSensitivity, number> = { low: 30, standard: 22, high: 15 };
const DEADZONE = 0.06;

function shapeInput(v: number): number {
  const a = Math.abs(v);
  if (a <= DEADZONE) return 0;
  return Math.sign(v) * Math.min(1, (a - DEADZONE) / (1 - DEADZONE));
}
function wrapDeg(d: number): number {
  return ((((d + 180) % 360) + 360) % 360) - 180;
}

export class TiltController {
  enabled = false;
  calibrated = false;
  hasSignal = false;
  sensitivity: TiltSensitivity = 'standard';
  roll = 0;
  forward = 0; // +1 = top tilted away from user / nose down
  rawRoll = 0;
  rawForward = 0;
  onSignalChange?: (ok: boolean) => void;
  onNeutralCaptured?: (neutral: TiltNeutralPoint) => void;
  private baseRollDeg = 0;
  private basePitchDeg = 0;
  private lastSignal = 0;
  private signalReported = false;

  private handleOrientation = (e: DeviceOrientationEvent) => {
    if (e.beta == null || e.gamma == null) return;
    const beta = (e.beta * Math.PI) / 180;
    const gamma = (e.gamma * Math.PI) / 180;
    // Gravity vector in natural device axes.
    const gxd = Math.sin(gamma) * Math.cos(beta);
    const gyd = -Math.sin(beta);
    const gzd = -Math.cos(gamma) * Math.cos(beta);
    // Rotate into the current screen axes (portrait / landscape / reverse).
    const th = (this.currentScreenAngle() * Math.PI) / 180;
    const gxs = Math.cos(th) * gxd - Math.sin(th) * gyd;
    const gys = Math.sin(th) * gxd + Math.cos(th) * gyd;
    const gzs = gzd;
    // Roll angle: 0 with the screen roughly upright, positive when the right edge drops.
    // Clamp the denominator so a phone lying flat does not produce wild values.
    const rollDeg = (Math.atan2(gxs, Math.max(0.12, -gys)) * 180) / Math.PI;
    // Pitch angle: 0 with the screen upright, grows as the top edge tilts away (toward flat).
    const pitchDeg = (Math.atan2(-gzs, -gys) * 180) / Math.PI;

    if (!this.calibrated) {
      this.baseRollDeg = rollDeg;
      this.basePitchDeg = pitchDeg;
      this.calibrated = true;
      this.onNeutralCaptured?.({ roll: rollDeg, pitch: pitchDeg, angle: wrapDeg(this.currentScreenAngle()) });
    }
    const dRoll = wrapDeg(rollDeg - this.baseRollDeg);
    const dFwd = wrapDeg(pitchDeg - this.basePitchDeg);
    const scale = SENS_DEG[this.sensitivity];
    this.rawRoll = shapeInput(dRoll / scale);
    this.rawForward = shapeInput(dFwd / scale);
    this.lastSignal = performance.now();
    if (!this.signalReported) {
      this.signalReported = true;
      this.hasSignal = true;
      this.onSignalChange?.(true);
    }
  };

  private handleScreenChange = () => {
    // New orientation: use the next sample as the new neutral.
    this.calibrated = false;
    this.rawRoll = 0;
    this.rawForward = 0;
  };

  private currentScreenAngle(): number {
    if (typeof screen !== 'undefined' && screen.orientation && typeof screen.orientation.angle === 'number') {
      return screen.orientation.angle;
    }
    return Number((window as unknown as { orientation?: number }).orientation ?? 0);
  }

  async enable(): Promise<boolean> {
    if (this.enabled) return true;
    const DOE = (window as unknown as { DeviceOrientationEvent?: typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (!DOE) return false;
    if (typeof DOE.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        // Only an explicit denial forces the touch-stick fallback. Some Android
        // builds resolve with "prompt" while the sensor stream is still starting.
        if (res === 'denied') return false;
      } catch {
        return false;
      }
    }
    this.enabled = true;
    this.calibrated = false;
    this.signalReported = false;
    this.hasSignal = false;
    window.addEventListener('deviceorientation', this.handleOrientation, true);
    if (typeof screen !== 'undefined' && screen.orientation) {
      screen.orientation.addEventListener('change', this.handleScreenChange);
    }
    window.addEventListener('orientationchange', this.handleScreenChange);
    return true;
  }

  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;
    window.removeEventListener('deviceorientation', this.handleOrientation, true);
    if (typeof screen !== 'undefined' && screen.orientation) {
      screen.orientation.removeEventListener('change', this.handleScreenChange);
    }
    window.removeEventListener('orientationchange', this.handleScreenChange);
    this.roll = 0; this.forward = 0; this.rawRoll = 0; this.rawForward = 0;
    this.hasSignal = false;
  }

  zero(): void {
    this.calibrated = false;
    this.rawRoll = 0; this.rawForward = 0;
  }

  // Apply a saved neutral pose. Returns false if it was saved for a different
  // screen orientation; the next sample then sets a fresh neutral.
  restoreNeutral(n: TiltNeutralPoint): boolean {
    if (!Number.isFinite(n.roll) || !Number.isFinite(n.pitch) || !Number.isFinite(n.angle)) return false;
    if (Math.abs(wrapDeg(this.currentScreenAngle() - n.angle)) > 1) return false;
    this.baseRollDeg = n.roll;
    this.basePitchDeg = n.pitch;
    this.calibrated = true;
    this.rawRoll = 0; this.rawForward = 0;
    return true;
  }

  update(dt: number): void {
    const now = performance.now();
    if (this.enabled && this.hasSignal && now - this.lastSignal > 1800) {
      this.hasSignal = false;
      this.signalReported = false;
      this.onSignalChange?.(false);
    }
    const k = 1 - Math.exp(-dt * 11);
    const live = this.enabled && this.hasSignal;
    const targetRoll = live ? this.rawRoll : 0;
    const targetFwd = live ? this.rawForward : 0;
    this.roll += (targetRoll - this.roll) * k;
    this.forward += (targetFwd - this.forward) * k;
  }
}
