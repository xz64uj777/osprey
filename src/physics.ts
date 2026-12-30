import * as THREE from 'three';

export const GEAR_HEIGHT = 1.92;
export const G = 9.81;
export const RHO0 = 1.225;
export const MAX_POWER_W = 8.0e6;
export const STATIC_THRUST = 250000;
export const SLIP_LIFT_FACTOR = 0.12;
export const WING_AREA = 55;
export const MASS = 21500;
export const NACELLE_RATE = 8.0;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const rad = (d: number) => (d * Math.PI) / 180;

export interface Controls {
  throttle: number; // 0..1
  nacelleTarget: number; // 0 airplane .. 90 hover
  pitch: number; // +1 = tilt forward / nose down
  roll: number; // +1 = right
  yaw: number; // +1 = right
  gearDown: boolean;
}

export interface SimEnv {
  groundHeight: number;
  slope: number;
  wind: THREE.Vector3;
  onPad?: boolean;
}

export interface TouchdownInfo {
  sinkRate: number;
  groundSpeed: number;
  rollDeg: number;
  pitchDeg: number;
  onPad: boolean;
}

export interface FlightState {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  vel: THREE.Vector3;
  omega: THREE.Vector3; // body rates: x = pitch up, y = yaw left, z = roll left (three.js convention)
  nacelleAngle: number;
  nacelleTarget: number;
  engine: number;
  throttle: number;
  gearDown: boolean;
  gearPos: number;
  onGround: boolean;
  crashed: boolean;
  crashReason: string;
  // derived telemetry
  kias: number;
  tas: number;
  agl: number;
  mslFt: number;
  heading: number;
  pitch: number; // rad, + nose up
  roll: number; // rad, + right wing down
  aoa: number; // rad
  slip: number; // rad
  verticalSpeedFpm: number;
  groundSpeed: number;
  gLoad: number;
  torquePct: number;
  rotorRpm: number;
  alpha: number;
  beta: number;
  airDensity: number;
  thrustN: number;
  liftN: number;
  dragN: number;
  stall: number; // 0..1
  nacelleMoving: boolean;
  touchdown: TouchdownInfo | null;
  flightTime: number;
  distance: number;
}

const _f = new THREE.Vector3();
const _u = new THREE.Vector3();
const _r = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vhat = new THREE.Vector3();
const _forceB = new THREE.Vector3();
const _forceW = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _tmpQ = new THREE.Quaternion();

export function createState(pos: THREE.Vector3, headingDeg: number, speed: number, nacelle: number, throttle: number): FlightState {
  const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -rad(headingDeg), 0, 'YXZ'));
  const state: FlightState = {
    pos: pos.clone(),
    quat,
    vel: new THREE.Vector3(Math.sin(rad(headingDeg)), 0, -Math.cos(rad(headingDeg))).multiplyScalar(speed),
    omega: new THREE.Vector3(),
    nacelleAngle: nacelle,
    nacelleTarget: nacelle,
    engine: throttle,
    throttle,
    gearDown: true,
    gearPos: 1,
    onGround: false,
    crashed: false,
    crashReason: '',
    kias: 0, tas: 0, agl: 0, mslFt: 0, heading: headingDeg, pitch: 0, roll: 0, aoa: 0, slip: 0,
    verticalSpeedFpm: 0, groundSpeed: 0, gLoad: 1, torquePct: 0, rotorRpm: 100,
    alpha: 0, beta: 0, airDensity: RHO0, thrustN: 0, liftN: 0, dragN: 0, stall: 0,
    nacelleMoving: false, touchdown: null, flightTime: 0, distance: 0,
  };
  updateTelemetry(state, { groundHeight: pos.y - GEAR_HEIGHT, slope: 0, wind: new THREE.Vector3() });
  return state;
}

export function airDensityAt(altM: number): number {
  const h = clamp(altM, -500, 11000);
  const t = 288.15 - 0.0065 * h;
  return RHO0 * Math.pow(t / 288.15, 4.2561);
}

function attachCL(a: number): number {
  // Cambered wing with a soft stall. Returns realistic CL across the range.
  if (a >= 0) {
    if (a <= 0.30) return 0.26 + 4.7 * a;
    if (a <= 0.48) return lerp(1.67, 1.0, smoothstep(0.30, 0.48, a));
    return Math.max(0.5, 1.0 - (a - 0.48) * 0.9);
  }
  const an = -a;
  if (an <= 0.20) return 0.26 - 4.7 * an;
  if (an <= 0.40) return lerp(-0.68, -0.48, smoothstep(0.20, 0.40, an));
  return -0.48 + Math.min(0.25, (an - 0.40) * 0.25);
}

function stallAmount(a: number): number {
  if (a > 0.31) return clamp((a - 0.31) / 0.12, 0, 1);
  if (a < -0.21) return clamp((-a - 0.21) / 0.12, 0, 1);
  return 0;
}

export function stepPhysics(s: FlightState, c: Controls, dt: number, env: SimEnv): void {
  if (s.crashed) return;

  // ---------- Engine & nacelle actuators ----------
  const ctrlThrottle = clamp(c.throttle, 0, 1);
  s.throttle = ctrlThrottle;
  const spoolTau = ctrlThrottle > s.engine ? 0.62 : 0.5;
  s.engine += (ctrlThrottle - s.engine) * (1 - Math.exp(-dt / spoolTau));
  s.nacelleTarget = clamp(c.nacelleTarget, 0, 90);
  const prevNac = s.nacelleAngle;
  const nacDelta = s.nacelleTarget - s.nacelleAngle;
  const maxStep = NACELLE_RATE * dt;
  s.nacelleAngle += clamp(nacDelta, -maxStep, maxStep);
  s.nacelleMoving = Math.abs(s.nacelleAngle - prevNac) > 1e-5;
  s.gearDown = c.gearDown;
  s.gearPos += clamp((s.gearDown ? 1 : 0) - s.gearPos, -dt / 2.0, dt / 2.0);

  // ---------- Attitude & air data ----------
  _f.set(0, 0, -1).applyQuaternion(s.quat);
  _u.set(0, 1, 0).applyQuaternion(s.quat);
  _r.set(1, 0, 0).applyQuaternion(s.quat);
  const heading = Math.atan2(_f.x, -_f.z);
  const pitch = Math.asin(clamp(_f.y, -1, 1));
  const roll = Math.atan2(-_r.y, _u.y);
  const altM = s.pos.y;
  const rho = airDensityAt(altM);
  const sigma = rho / RHO0;

  _vB.copy(s.vel).sub(env.wind).applyQuaternion(_tmpQ.copy(s.quat).invert());
  const V = _vB.length();
  const u = -_vB.z;
  // Wing aerodynamics only make sense when air flows mostly from ahead.
  // In a hover or steep vertical climb the wing is not flying.
  const aeroActive = V > 8 && u > 0.22 * V;
  const alpha = aeroActive ? clamp(Math.atan2(-_vB.y, Math.max(0.8, Math.abs(u))), -1.2, 1.2) : 0;
  const beta = V > 1.0 ? Math.asin(clamp(_vB.x / V, -1, 1)) : 0;
  const qbar = 0.5 * rho * V * V;
  const aoaDeg = alpha;
  const nac = rad(s.nacelleAngle);
  const sinN = Math.sin(nac);
  const cosN = Math.cos(nac);

  // ---------- Thrust ----------
  const dirThrust = _tmp.set(0, sinN, -cosN); // body: +Y hover, -Z airplane
  const axial = Math.max(0, _vB.dot(dirThrust));
  const tStatic = STATIC_THRUST * Math.pow(sigma, 0.75) * (1 - 0.18 * clamp(axial / 40, 0, 1));
  const pAvail = MAX_POWER_W * Math.pow(sigma, 0.85);
  const tMax = Math.min(tStatic, pAvail / Math.max(axial, 24));
  // The terrain height under water is the seabed; the playable surface is sea level.
  const overWater = env.groundHeight < 0 && !env.onPad;
  const surfaceHeight = overWater ? 0 : env.groundHeight;
  const aglNow = s.pos.y - GEAR_HEIGHT - surfaceHeight;
  const groundEffect = aglNow < 32 && sinN > 0.3 ? 1 + 0.14 * Math.exp(-Math.max(0, aglNow) / 7.5) * sinN * sinN : 1;
  const thrust = tMax * s.engine * groundEffect;

  // ---------- Lift ----------
  const cl = aeroActive ? attachCL(alpha) : 0;
  const st = aeroActive ? stallAmount(alpha) : 0;
  let liftDirB: THREE.Vector3;
  if (V > 1.0) {
    _vhat.copy(_vB).multiplyScalar(1 / V);
    liftDirB = _tmp2.set(0, 1, 0).addScaledVector(_vhat, -_vhat.y);
    if (liftDirB.lengthSq() < 1e-4) liftDirB.set(0, 1, 0);
    liftDirB.normalize();
  } else {
    liftDirB = _tmp2.set(0, 1, 0);
  }
  // Ground effect reduces induced drag and adds a little wing lift cushion.
  const qbarEff = qbar * (aglNow < 18 ? 1 + 0.08 * Math.exp(-Math.max(0, aglNow) / 6) : 1);
  const wingLift = qbarEff * WING_AREA * cl;
  // Proprotors blow air over the wing. This offloads the rotors in hover and transition.
  const slipLift = thrust * sinN * SLIP_LIFT_FACTOR * clamp(1 - V / 75, 0, 1);

  // ---------- Drag & side force ----------
  const cd = 0.115 + 0.055 * cl * cl + s.gearPos * 0.022 + st * 0.16 + Math.abs(beta) * 0.22;
  const drag = qbar * WING_AREA * cd;
  const sideForce = -qbar * WING_AREA * 0.95 * Math.sin(beta * 0.9);

  // ---------- Assemble forces (body) ----------
  _forceB.set(0, 0, 0);
  _forceB.addScaledVector(dirThrust, thrust);
  _forceB.addScaledVector(liftDirB, wingLift + slipLift);
  if (V > 1.0) _forceB.addScaledVector(_vhat, -drag);
  _forceB.x += sideForce;
  const normalForceN = Math.max(0, _forceB.y + Math.cos(pitch) * 0); // used only for rough G load

  // Convert to world, add gravity
  _forceW.copy(_forceB).applyQuaternion(s.quat);
  _forceW.y -= MASS * G;

  // ---------- Attitude control (digital fly-by-wire) ----------
  const rotorAuth = smoothstep(35, 70, s.nacelleAngle);
  const aeroSpeedFactor = clamp(qbar / 1100, 0, 1);
  const pitchRollAuth = rotorAuth + (1 - rotorAuth) * (0.05 + 0.95 * aeroSpeedFactor);
  const yawAuth = rotorAuth + (1 - rotorAuth) * (0.08 + 0.92 * aeroSpeedFactor);
  const airFactor = clamp(1 - rotorAuth * 0.8, 0, 1);

  const canRotateOnGround = s.gearPos > 0.6 && s.nacelleAngle < 35 && V > 48 && !s.onGround;
  let targetRoll = c.roll * lerp(0.55, 0.72, aeroSpeedFactor * (1 - rotorAuth));
  // Automatic pitch trim: in forward flight, neutral steering holds a level-flight
  // attitude for the current speed. Tilt forward/back adds +/- 15 degrees.
  const airplaneBlend = (1 - rotorAuth) * clamp((V - 30) / 35, 0, 1);
  const alphaLevel = qbar > 50 ? (MASS * G) / (qbar * WING_AREA) : 9;
  const baseTrim = clamp((alphaLevel - 0.26) / 4.7, 0, 0.2) * airplaneBlend;
  let targetPitch = baseTrim - c.pitch * 0.27;
  if (s.onGround) {
    targetRoll = 0;
    if (!canRotateOnGround) targetPitch = 0;
  }
  targetRoll = clamp(targetRoll, -0.78, 0.78);
  targetPitch = clamp(targetPitch, -0.3, 0.3);

  const pitchRate = s.omega.x;
  const rollRateRight = -s.omega.z;
  const yawRateRight = -s.omega.y;
  let aPitch = (4.4 * (targetPitch - pitch) - 3.4 * pitchRate) * pitchRollAuth;
  let aRoll = (5.8 * (targetRoll - roll) - 3.3 * rollRateRight) * pitchRollAuth;
  let aYawRight = (2.4 * (c.yaw * 0.52 * (s.onGround ? 0.75 : Math.min(1, 0.35 + 0.65 * yawAuth)) - yawRateRight)) * yawAuth;
  // Weathervane effect: nose follows relative wind in forward flight, helps coordinated turns.
  aYawRight += 0.85 * beta * clamp(V / 55, 0, 1) * (1 - rotorAuth * 0.85);

  // Subtle turbulence (rotor and airframe buffet).
  const t = s.flightTime;
  const turb = s.onGround ? 0 : (0.012 + 0.03 * airFactor * clamp(V / 80, 0, 1));
  aPitch += turb * (Math.sin(t * 3.1 + 1.3) * 0.6 + Math.sin(t * 7.3) * 0.4);
  aRoll += turb * (Math.sin(t * 2.7 + 0.4) * 0.6 + Math.sin(t * 6.1 + 2.0) * 0.4);
  aYawRight += turb * 0.6 * Math.sin(t * 2.2 + 0.7);
  const buffet = st * clamp(V / 50, 0, 1);
  aPitch += buffet * 0.09 * Math.sin(t * 23.0);
  aRoll += buffet * 0.12 * Math.sin(t * 19.0 + 1.0);

  if (s.onGround) {
    // Wheel contact keeps the wings level and stops residual roll rate.
    const extraLevel = 6.0 * (0 - roll) - 4.0 * rollRateRight;
    aRoll = lerp(aRoll, extraLevel, 0.65);
  }
  if (!s.gearDown && s.gearPos < 0.5 && s.onGround) {
    // Can't happen after crash checks, kept for safety.
  }

  // Integrate angular rates.
  s.omega.x += aPitch * dt;
  s.omega.y += -aYawRight * dt;
  s.omega.z += -aRoll * dt;
  s.omega.clampLength(0, 2.2);
  _axis.copy(s.omega);
  const wLen = _axis.length();
  if (wLen > 1e-6) {
    _axis.multiplyScalar(1 / wLen);
    _dq.setFromAxisAngle(_axis, wLen * dt);
    // Body rates: apply the incremental rotation in the aircraft's local frame.
    s.quat.multiply(_dq).normalize();
  }

  // ---------- Linear integration ----------
  const acc = _tmp.copy(_forceW).multiplyScalar(1 / MASS);
  s.vel.addScaledVector(acc, dt);
  // Gentle drag keeps terminal velocity sane if something goes wrong at high altitude.
  s.pos.addScaledVector(s.vel, dt);

  // ---------- Ground interaction ----------
  const gh = surfaceHeight;
  const floorY = gh + (s.gearDown || s.gearPos > 0.5 ? GEAR_HEIGHT : 1.35);
  let touched = false;
  if (overWater) {
    // No wheel support over water, even in the shallow coastal strip.
    s.onGround = false;
    if (s.pos.y <= floorY + 0.015) {
      crash(s, 'Ditched in the sea');
      return;
    }
  }
  if (!s.onGround) {
    if (s.pos.y <= floorY + 0.015) {
      const vSink = -s.vel.y;
      const vRef = Math.hypot(s.vel.x, s.vel.z);
      const rollNow = Math.atan2(-_r.y, _u.y);
      if (s.gearPos < 0.7) {
        crash(s, 'Landing gear was not down');
        return;
      }
      if (vSink > 4.6) {
        crash(s, `Hard landing — sink rate ${(vSink * 196.85).toFixed(0)} ft/min`);
        return;
      }
      if (Math.abs(rollNow) > 0.34) {
        crash(s, 'Wingtip struck the ground');
        return;
      }
      if (pitch < -0.22 || pitch > 0.52) {
        crash(s, 'Fuselage struck the ground');
        return;
      }
      if (env.slope > 0.34 && !env.onPad) {
        crash(s, 'Impact with steep terrain');
        return;
      }
      s.onGround = true;
      s.vel.y = 0;
      s.pos.y = floorY;
      s.touchdown = {
        sinkRate: vSink * 196.85,
        groundSpeed: vRef * 1.94384,
        rollDeg: (rollNow * 180) / Math.PI,
        pitchDeg: (pitch * 180) / Math.PI,
        onPad: !!env.onPad,
      };
      touched = true;
      s.gearDown = true;
      s.gearPos = 1;
      // Kill residual side/vertical forces by leveling angular rates slightly.
      s.omega.x *= 0.4;
      s.omega.y *= 0.5;
    }
  } else {
    // Stay on the ground unless lift exceeds weight.
    if (s.pos.y <= floorY) {
      s.pos.y = floorY;
      if (s.vel.y < 0) s.vel.y = 0;
    } else if (s.pos.y > floorY + 0.04) {
      s.onGround = false;
    } else {
      // Soft contact while rotationally lifting off.
      const vy = s.vel.y;
      if (vy < -0.2) s.vel.y = 0;
    }
  }

  if (s.onGround) {
    // Horizontal friction + gentle auto-brakes at low power. Geometry-level stays flat via angular controller.
    const vx = s.vel.x, vz = s.vel.z;
    const spH = Math.hypot(vx, vz);
    if (spH > 0.01) {
      const braking = s.throttle < 0.22;
      const decel = braking ? 3.2 : 0.32;
      const dv = Math.min(spH, decel * dt);
      s.vel.x -= (vx / spH) * dv;
      s.vel.z -= (vz / spH) * dv;
    }
    // Keep lateral roll from building on wheels.
    if (s.omega.x * 0 + 1 > 0) {
      // no-op; attitude controller holds 0 pitch
    }
    // Fold gear if requested while parked is handled by normal gear logic.
  }

  // ---------- Telemetry ----------
  s.flightTime += dt;
  s.distance += V * dt;

  // Update derived state
  const tas = V; // true airspeed
  const kias = tas * Math.sqrt(sigma) * 1.94384;
  s.tas = tas;
  s.kias = kias;
  s.airDensity = rho;
  s.groundSpeed = Math.hypot(s.vel.x, s.vel.z) * 1.94384;
  s.verticalSpeedFpm = s.vel.y * 196.85;
  s.heading = ((heading * 180) / Math.PI + 360) % 360;
  s.pitch = pitch;
  s.roll = roll;
  s.aoa = aoaDeg;
  s.slip = beta;
  s.thrustN = thrust;
  s.liftN = wingLift + slipLift;
  s.dragN = drag;
  s.stall = st;
  s.alpha = alpha;
  s.beta = beta;
  updateAltitude(s,env);
  s.torquePct = clamp(s.engine * 100, 0, 100);
  s.rotorRpm = 99 + s.engine * 1.5;
  // Load factor: net non-gravity force along world up, divided by weight.
  // Level flight and a steady hover read about 1.0; parked aircraft read 1.0.
  const vertForce = _forceW.y + MASS * G;
  s.gLoad = s.onGround ? 1 : clamp(vertForce / (MASS * G), -1, 5);
  s.nacelleMoving = s.nacelleMoving;
  void touched;
  void normalForceN;
}

function crash(s: FlightState, reason: string): void {
  s.crashed = true;
  s.crashReason = reason;
  s.onGround = true;
  s.vel.multiplyScalar(0.15);
}

/** Clearance from the landing-gear reference, and sea-level altitude separately. */
export function updateAltitude(s:FlightState,env:Pick<SimEnv,'groundHeight'|'onPad'>):void {
  const surface=env.groundHeight<0&&!env.onPad?0:env.groundHeight;
  s.agl=Math.max(0,s.pos.y-GEAR_HEIGHT-surface);
  s.mslFt=s.pos.y*3.28084;
}

export function updateTelemetry(s: FlightState, env: SimEnv): void {
  _vB.copy(s.vel).sub(env.wind).applyQuaternion(_tmpQ.copy(s.quat).invert());
  const V = _vB.length();
  const rho = airDensityAt(s.pos.y);
  _f.set(0, 0, -1).applyQuaternion(s.quat);
  _u.set(0, 1, 0).applyQuaternion(s.quat);
  _r.set(1, 0, 0).applyQuaternion(s.quat);
  s.heading = ((Math.atan2(_f.x, -_f.z) * 180) / Math.PI + 360) % 360;
  s.pitch = Math.asin(clamp(_f.y, -1, 1));
  s.roll = Math.atan2(-_r.y, _u.y);
  s.tas = V;
  s.kias = V * Math.sqrt(rho / RHO0) * 1.94384;
  updateAltitude(s,env);
  s.verticalSpeedFpm = s.vel.y * 196.85;
  s.groundSpeed = Math.hypot(s.vel.x, s.vel.z) * 1.94384;
}

export function hoverTrimPower(altitudeAgl: number): number {
  // Throttle needed to hover at the base (sea-level density), including slipstream lift and ground effect.
  const ge = altitudeAgl < 32 ? 1 + 0.14 * Math.exp(-Math.max(0, altitudeAgl) / 7.5) : 1;
  const sigma = airDensityAt(18.06 + GEAR_HEIGHT + altitudeAgl) / RHO0;
  const tMax = STATIC_THRUST * Math.pow(sigma, 0.75);
  return (MASS * G) / (tMax * ge * (1 + SLIP_LIFT_FACTOR)) + 0.004;
}

export { clamp, lerp, smoothstep, rad };
