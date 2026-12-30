/// <reference types="vite/client" />
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './style.css';
import * as THREE from 'three';
import { OspreyModel, OspreyPose } from './aircraft';
import {
  World, createWorld, createPadBeacon, groundInfo, BASE_ELEV,
  PAD01_X, PAD01_Z, PAD01_RADIUS, onPad01,
} from './world';
import {
  FlightState, Controls, SimEnv, TouchdownInfo, createState, stepPhysics, updateTelemetry, updateAltitude,
  GEAR_HEIGHT, hoverTrimPower, clamp, lerp, rad, MASS, G, WING_AREA, RHO0,
} from './physics';
import { TiltController, TiltSensitivity, TiltNeutralPoint } from './tilt';
import { SimAudio } from './audio';
import { bindHeldButton } from './held-button';
import { FLIGHT_KEY, AUTOSAVE_SECONDS, readCheckpoint, writeCheckpoint, launchAction } from './save-game';
import { normalizeSensitivity, sensitivityGain, toggleDirection, stepThrottle, type ToggleDirection, type Sensitivity } from './power-toggle';
import { MISSIONS, SITES, sitePosition, qualifiesLanding, advanceDwell, fuelAfter, rewardCareer, repairCareer, repairCost, canFly, EMPTY_CAREER, simFrameSeconds, assistThrottle, type MissionId, type MissionDef, type Career } from './operations';

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
const $id = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const sceneCanvas = $id<HTMLCanvasElement>('scene');
const hudCanvas = $id<HTMLCanvasElement>('hudCanvas');
const hudCtx = hudCanvas.getContext('2d')!;
const compassCanvas = $id<HTMLCanvasElement>('compassCanvas');
const menuEl = $id('menu');
const hudEl = $id('hud');
const missionGrid = $id('missionGrid');
const launchBtn = $id<HTMLButtonElement>('launchBtn');
const launchLabel = $id('launchLabel');
const launchHint = $id('launchHint');
const steerNote = $id('steerNote');
const steerSelect = $id('steerSelect');
const pauseOverlay = $id('pauseOverlay');
const resultOverlay = $id('resultOverlay');
const tiltHint = $id('tiltHint');
const toastEl = $id('toast');
const warningEl = $id('warning');
const rotateNote = $id('rotateNote');
const menuFoot = document.querySelector<HTMLElement>('.menu-foot')!;
const camLabel = $id('camLabel');
const steerPanel = $id('steerPanel');
const deck = $id('deck');

// ---------------------------------------------------------------------------
// Mission metadata
// ---------------------------------------------------------------------------
type InputMode = 'tilt' | 'touch';
type AppState = 'menu' | 'flying' | 'paused' | 'complete' | 'crashed';
type NacelleSensitivity = Sensitivity;
const PAD_TARGET = new THREE.Vector3(PAD01_X, BASE_ELEV + 2.0, PAD01_Z);

function padTargetVec(): THREE.Vector3 { return PAD_TARGET; }

// ---------------------------------------------------------------------------
// Local persistence: best times per mission
// ---------------------------------------------------------------------------
function loadBest(): Partial<Record<MissionId, number>> {
  try {
    const raw = localStorage.getItem('osprey-best-v1');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed ? parsed : {};
  } catch { return {}; }
}
function saveBest(id: MissionId, seconds: number): void {
  const prev = bestTimes[id];
  if (prev == null || seconds < prev) {
    bestTimes[id] = seconds;
    try { localStorage.setItem('osprey-best-v1', JSON.stringify(bestTimes)); } catch { /* ignore */ }
  }
}
let bestTimes = loadBest();

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function fmtTimeTenths(sec: number): string {
  const s = Math.max(0, sec);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

// ---------------------------------------------------------------------------
// Renderer, scene, world, aircraft
// ---------------------------------------------------------------------------
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas: sceneCanvas, antialias: true, powerPreference: 'high-performance', alpha: false });
} catch (err) {
  document.body.innerHTML = '<div style="padding:24px;font-family:monospace;color:#fff">This device could not start WebGL. Close other apps and reload.</div>';
  throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(58, 1, 0.08, 22000);
camera.position.set(30, 26, 34);
scene.add(camera);

const world: World = createWorld(scene);
const osprey = new OspreyModel();
scene.add(osprey.group);
const padBeacon = createPadBeacon(scene);

// ---------------------------------------------------------------------------
// Global simulation state
// ---------------------------------------------------------------------------
const tilt = new TiltController();
const audio = new SimAudio();

let appState: AppState = 'menu';
let selectedMission: MissionId = 'supply';
let currentMission: MissionId = 'supply';
let inputMode: InputMode = 'tilt';
const CAM_NAMES = ['CHASE', 'COCKPIT', 'WIDE', 'ORBIT', 'TOP'] as const;
const CAM_COCKPIT = 1, CAM_ORBIT = 3, CAM_TOP = 4;
let camMode = 0;
// Orbit view angles (radians). 0 yaw = directly behind the aircraft.
const ORBIT_ELEV_DEF = 0.24, ORBIT_ELEV_MIN = -0.12, ORBIT_ELEV_MAX = 1.35;
let orbitYaw = 0;
let orbitElev = ORBIT_ELEV_DEF;
let nacelleSensitivity: NacelleSensitivity = 100;
type ExtraSensitivity = 'stick' | 'throttle' | 'yaw' | 'camera';
const controlSensitivity: Record<ExtraSensitivity, Sensitivity> = {stick:100,throttle:100,yaw:100,camera:100};
type Quality = 'low' | 'standard' | 'high';
let quality: Quality = 'standard';
let fps = 60, fuel=100, holdAltitude:number|null=null, lastSaveAt=0;
let career: Career = loadCareer();
const CAREER_KEY='osprey-career-v1';
const SAVE_MISSION_STEPS: Record<string, number> = Object.fromEntries(MISSIONS.map(m => [m.id, m.id==='hover'?2:Math.max(1,m.legs.length)]));
let saveWarningShown = false;
function loadCareer():Career {
  try {
    const c=JSON.parse(localStorage.getItem('osprey-career-v1')||'null');
    if(c && Number.isFinite(c.credits) && Number.isFinite(c.condition) && Number.isFinite(c.sorties) && Array.isArray(c.completed))
      return {credits:Math.max(0,c.credits),condition:clamp(c.condition,45,100),sorties:Math.max(0,c.sorties),completed:[...new Set<MissionId>(c.completed.filter((id:MissionId)=>MISSIONS.some(m=>m.id===id&&m.legs.length)))]};
  }catch{}
  return {...EMPTY_CAREER,completed:[]};
}
function saveCareer(){try{localStorage.setItem(CAREER_KEY,JSON.stringify(career));}catch{}}
function renderCareer(){
  $id('careerStats').textContent=`${Math.round(career.credits)} CR · AIRFRAME ${Math.round(career.condition)}% · ${career.completed.length}/6 CONTRACTS`;
  const b=$id<HTMLButtonElement>('repairBtn');const cost=repairCost(career);
  b.textContent=cost===0?'AIRFRAME SERVICED':`SERVICE · ${cost} CR`;
  b.disabled=cost===0||career.credits<cost;

}
function clearFlight(){try{localStorage.removeItem(FLIGHT_KEY);}catch{}}
function applyQuality(){
  const target=quality==='low'?0.8:quality==='high'?2:1.25;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,target));
  renderer.shadowMap.enabled=quality!=='low';
  resize();
}


// ---------------------------------------------------------------------------
// Local persistence: options (steering, sensitivities, tilt neutral point)
// ---------------------------------------------------------------------------
interface SavedOptions {
  steering: InputMode;
  tiltSensitivity: TiltSensitivity;
  nacelleSensitivity: NacelleSensitivity;
  controlSensitivity: Record<ExtraSensitivity, Sensitivity>;
  neutral: TiltNeutralPoint | null;
  quality: Quality;
}
const OPTIONS_KEY = 'osprey-options-v1';
const SENS_VALUES = ['low', 'standard', 'high'];
let savedNeutral: TiltNeutralPoint | null = null;
let pendingNeutralSave = false;

function loadOptions(): Partial<SavedOptions> {
  try {
    const raw = localStorage.getItem(OPTIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed ? parsed : {};
  } catch { return {}; }
}
function saveOptions(): void {
  const opts: SavedOptions = {
    steering: inputMode,
    tiltSensitivity: tilt.sensitivity,
    nacelleSensitivity,
    controlSensitivity: {...controlSensitivity},
    neutral: savedNeutral, quality,
  };
  try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(opts)); } catch { /* ignore */ }
}
function applySavedOptions(): void {
  const o = loadOptions();
  if (o.steering === 'tilt' || o.steering === 'touch') inputMode = o.steering;
  tilt.sensitivity=normalizeSensitivity(o.tiltSensitivity,73,147);
  nacelleSensitivity=normalizeSensitivity(o.nacelleSensitivity);
  for(const key of Object.keys(controlSensitivity) as ExtraSensitivity[]) controlSensitivity[key]=normalizeSensitivity(o.controlSensitivity?.[key]);
  if(o.quality && SENS_VALUES.includes(o.quality)) quality=o.quality;
  const n = o.neutral;
  if (n && typeof n === 'object' && Number.isFinite(n.roll) && Number.isFinite(n.pitch) && Number.isFinite(n.angle)) {
    savedNeutral = { roll: n.roll, pitch: n.pitch, angle: n.angle };
  }
}
applySavedOptions();
tilt.onNeutralCaptured = (n) => {
  if (!pendingNeutralSave) return;
  pendingNeutralSave = false;
  savedNeutral = n;
  saveOptions();
};

let launching = false;
let elapsed = 0;
let lastFrame = performance.now();
let accumulator = 0;
const FIXED_DT = 1 / 90;
let hudSlowTimer = 0;

const controls: Controls = { throttle: 0.12, nacelleTarget: 90, pitch: 0, roll: 0, yaw: 0, gearDown: true };
const env: SimEnv = { groundHeight: BASE_ELEV, slope: 0, wind: new THREE.Vector3(), onPad: true };

const showcasePos = new THREE.Vector3(PAD01_X, BASE_ELEV + GEAR_HEIGHT + 0.015, PAD01_Z);
const showcaseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -rad(42), 0, 'YXZ'));
let state: FlightState = createState(showcasePos, 42, 0, 90, 0.1);

// applied steering values (tilt / stick / keys)
let appRoll = 0, appPitch = 0, yawSmoothed = 0;
let touchRoll = 0, touchPitch = 0;
const keys = new Set<string>();
const yawHeld = {left: false, right: false};
let resetYawLeft = () => {};
let resetYawRight = () => {};

// touch-down tracking
let prevTouchdownRef: TouchdownInfo | null = null;
let lastTouchdown: (TouchdownInfo & { time: number; x: number; z: number; onPad01: boolean }) | null = null;

interface Runtime {
  id: MissionId;
  step: number;
  stepCount: number;
  stepEnteredAt: number;
  stepStartDist: number;
  condTimer: number;
  holdTimer: number;
  holdOutsideTimer: number;
  holdOffsetSum: number;
  holdOffsetCount: number;
  lastPadTouchAt: number;
  maxKias: number;
  maxAltFt: number;
  maxG: number;
  progress: number;
  stepLabel: string;
  stepText: string;
  targetPos: THREE.Vector3 | null;
  targetLabel: string;
  targetKind: 'pad' | '';
  landSink: number;
  landSpeed: number;
  landOffset: number;
  done: boolean;
  resultAt: number;
  freeLandedOnce: boolean;
}
function blankRuntime(id: MissionId): Runtime {
  return {
    id, step: 0, stepCount: 1, stepEnteredAt: 0, stepStartDist: 0, condTimer: 0,
    holdTimer: 0, holdOutsideTimer: 0, holdOffsetSum: 0, holdOffsetCount: 0,
    lastPadTouchAt: -1, maxKias: 0, maxAltFt: 0, maxG: 1,
    progress: 0, stepLabel: 'STEP 1', stepText: '', targetPos: null, targetLabel: '', targetKind: '',
    landSink: 0, landSpeed: 0, landOffset: 0, done: false, resultAt: 0, freeLandedOnce: false,
  };
}
let runtime: Runtime = blankRuntime('supply');

// camera smoothing
const camPos = new THREE.Vector3();
const camTarget = new THREE.Vector3();
const camUp = new THREE.Vector3(0, 1, 0);
let camSnap = true;
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _e1 = new THREE.Euler();
const _wind = new THREE.Vector3();

// toast / timers
let toastTimeout = 0;
let resultTimeout = 0;
let noSignalSince = 0;
let tiltHintDismissed = false;
let tiltLiveAnnounced = false;
let pendingResumeToast = '';
let lastWarnText = '';
let lastWarnBeep = -10;
let lastSpokenTouchdown = -1;
let lastPhaseText = '';
let hudSlowUnlocked = true;

function showToast(msg: string, duration = 2500): void {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  toastEl.style.opacity = '1';
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => {
    toastEl.style.opacity = '0';
    window.setTimeout(() => { if (toastEl.style.opacity === '0') toastEl.classList.add('hidden'); }, 240);
  }, duration);
}

// ---------------------------------------------------------------------------
// Input mode UI
// ---------------------------------------------------------------------------
const TILT_MENU_HINT = 'Allow motion access when asked. Hold the phone naturally and tilt to steer. Calibration is available in Options.';
const STICK_MENU_HINT = 'Use the left joystick to roll and pitch. The power toggle and the nacelle bar are under your right thumb.';

function updateInputModeUI(): void {
  steerSelect.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.classList.toggle('active', b.dataset.mode === inputMode));
  pauseOverlay.querySelectorAll<HTMLButtonElement>('#pauseSteer button').forEach(b => b.classList.toggle('active', b.dataset.mode === inputMode));
  steerNote.textContent = inputMode === 'tilt' ? 'Tilt your phone like the yoke' : 'Drag the on-screen stick';
  launchHint.textContent = inputMode === 'tilt' ? TILT_MENU_HINT : STICK_MENU_HINT;
  steerPanel.classList.toggle('hidden', inputMode !== 'touch');
  deck.classList.toggle('tilt-mode', inputMode === 'tilt');
  if (inputMode === 'touch') { touchRoll = 0; touchPitch = 0; resetJoystickVisual(); }
}

function updateOptionButtons(): void {
  document.querySelectorAll<HTMLButtonElement>('#pauseQuality button').forEach(b=>b.classList.toggle('active',b.dataset.quality===quality));
  pauseOverlay.querySelectorAll<HTMLInputElement>('[data-sensitivity]').forEach(input=>{
    const key=input.dataset.sensitivity!;
    const v=key==='tilt'?tilt.sensitivity:key==='nacelle'?nacelleSensitivity:controlSensitivity[key as ExtraSensitivity];
    input.value=String(v);
    const output=pauseOverlay.querySelector<HTMLOutputElement>(`[data-sensitivity-value="${key}"]`);
    if(output)output.value=`${v}%`;
  });
}

// Enable motion and restore the saved neutral pose when the screen orientation matches.
async function enableTilt(): Promise<boolean> {
  const ok = await tilt.enable();
  if (ok && savedNeutral) tilt.restoreNeutral(savedNeutral);
  return ok;
}

async function setInputMode(mode: InputMode, requestPermission = false): Promise<boolean> {
  let next = mode;
  if (next === 'tilt' && requestPermission) {
    const ok = await enableTilt();
    if (!ok) next = 'touch';
  }
  if (next === 'touch') tilt.disable();
  inputMode = next;
  saveOptions();
  updateInputModeUI();
  if (appState === 'flying') {
    if (inputMode === 'tilt') {
      noSignalSince = performance.now();
      tiltHintDismissed = false;
      tiltLiveAnnounced = false;
    }
    hideTiltHint();
  }
  return next === mode;
}

// ---------------------------------------------------------------------------
// Menu UI
// ---------------------------------------------------------------------------
function renderMissions(): void {
  missionGrid.innerHTML = '';
  renderCareer();
  for (const m of MISSIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mission-card' + (selectedMission === m.id ? ' active' : '');
    btn.dataset.mission = m.id;
    const best = bestTimes[m.id];
    const unlocked=canFly(m.id,career);
    const tag = !unlocked ? `LOCKED · ${m.unlock} WINS` : best != null ? `BEST ${fmtTime(best)}` : m.tag;
    btn.disabled=!unlocked;
    const tagCls = best != null ? 'mc-tag best' : 'mc-tag';
    btn.innerHTML = `<div class="mc-top"><span class="mc-code">${m.code}</span><span class="${tagCls}">${tag}</span></div><h3>${m.title}</h3><p>${m.desc}</p>`;
    btn.addEventListener('click', () => {
      if (appState !== 'menu') return;
      selectedMission = m.id;
      audio.init(); audio.click();
      renderMissions();
      updateLaunchLabel();
    });
    missionGrid.appendChild(btn);
  }
}
function currentDef(): MissionDef { return MISSIONS.find(m => m.id === selectedMission)!; }
function updateLaunchLabel(): void {
  const saved = readFlight();
  launchLabel.textContent = saved ? `CONTINUE ${currentDefById(saved.id).title}` : `LAUNCH ${currentDef().title}`;
  const newBtn=$id<HTMLButtonElement>('newFlightBtn');
  newBtn.classList.toggle('hidden',!saved);
  newBtn.textContent = `START NEW ${currentDef().title}`;
}
function updateMenuFoot(): void {
  const portrait = window.innerWidth / window.innerHeight < 0.82;
  menuFoot.textContent = portrait
    ? 'TIP: UNFOLD OR TURN SIDEWAYS FOR THE FULL COCKPIT VIEW · PROCEDURAL FLIGHT MODEL'
    : 'PROCEDURAL FLIGHT MODEL · NOT FOR REAL-WORLD FLIGHT TRAINING';
}

// ---------------------------------------------------------------------------
// Landing-site navigation, not flight gates.
// ---------------------------------------------------------------------------
function updateLandingBeacon(t:number):void {
  padBeacon.visible=runtime.targetKind==='pad' && runtime.targetPos!==null && (appState==='flying'||appState==='complete');
  if(padBeacon.visible&&runtime.targetPos){
    padBeacon.position.copy(runtime.targetPos);padBeacon.position.y-=1.5;
    const ring=padBeacon.children[0] as THREE.Mesh;
    (ring.material as THREE.MeshBasicMaterial).opacity=.26+.2*(.5+.5*Math.sin(t*2.6));
  }
}
function readFlight(): any {
  try {return readCheckpoint(localStorage,SAVE_MISSION_STEPS);}catch{return null;}
}
function saveFlight(){
  if(appState!=='flying'&&appState!=='paused')return;
  let success=false;
  try {
    success=writeCheckpoint(localStorage,{version:1,id:currentMission,fuel,controls,runtime,
      holdAltitude,camMode,orbitYaw,orbitElev,lastTouchdown,
      state:{...state,pos:state.pos.toArray(),quat:state.quat.toArray(),vel:state.vel.toArray(),omega:state.omega.toArray()}});
  }catch{}
  if(success){lastSaveAt=state.flightTime;saveWarningShown=false;}
  else if(!saveWarningShown){saveWarningShown=true;showToast('SAVE UNAVAILABLE — CHECK BROWSER STORAGE',3200);}
}
function restoreFlight(){
  const f=readFlight();if(!f)return;
  startMission(f.id, false);
  const {pos,quat,vel,omega,...scalars}=f.state;
  Object.assign(state,scalars,{pos:new THREE.Vector3().fromArray(pos),quat:new THREE.Quaternion().fromArray(quat).normalize(),vel:new THREE.Vector3().fromArray(vel),omega:new THREE.Vector3().fromArray(omega)});
  Object.assign(controls,{throttle:clamp(f.controls.throttle,0,1),nacelleTarget:clamp(f.controls.nacelleTarget,0,90),gearDown:!!f.controls.gearDown});
  Object.assign(runtime,f.runtime,{targetPos:null,done:false});
  prevTouchdownRef=state.touchdown;
  lastTouchdown=f.lastTouchdown??(state.onGround&&state.touchdown?{...state.touchdown,time:state.flightTime,x:state.pos.x,z:state.pos.z,onPad01:onPad01(state.pos.x,state.pos.z)}:null);
  fuel=clamp(f.fuel,0,100);lastSaveAt=state.flightTime;
  holdAltitude=Number.isFinite(f.holdAltitude)&&!state.onGround&&state.nacelleAngle>=75?f.holdAltitude:null;
  $id('assistBtn').textContent=holdAltitude===null?'ASSIST OFF':'ASSIST ON';
  camMode=Number.isInteger(f.camMode)?clamp(f.camMode,0,CAM_NAMES.length-1):0;
  camLabel.textContent=CAM_NAMES[camMode];
  orbitYaw=Number.isFinite(f.orbitYaw)?f.orbitYaw:0;
  orbitElev=Number.isFinite(f.orbitElev)?clamp(f.orbitElev,ORBIT_ELEV_MIN,ORBIT_ELEV_MAX):ORBIT_ELEV_DEF;
  camSnap=true;
  updateEnv();
  // Older saves used continuous terrain instead of the visible triangles.
  // Keep parked saves parked and prevent a low airborne save spawning in the ground.
  if(env.groundHeight>=0 || env.onPad){
    const floor=env.groundHeight+(state.gearDown||state.gearPos>.5?GEAR_HEIGHT:1.35);
    if(state.onGround){state.pos.y=floor;state.vel.y=0;}
    else if(state.pos.y<floor){state.pos.y=floor+Math.max(1,Number.isFinite(state.agl)?state.agl:1);}
  }
  osprey.group.position.copy(state.pos);osprey.group.quaternion.copy(state.quat);
  updateTelemetry(state,env);updateMission(0);updateModeButtons();updateHudSlow();updateHudFast();
  saveFlight();showToast('SAVED FLIGHT RESTORED',2200);
}
// ---------------------------------------------------------------------------
// Mission start / stop
// ---------------------------------------------------------------------------
function windAt(p: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  // Wind from 250 deg at 3 kt, slightly stronger and gusty with height.
  const dirX = Math.sin(rad(70)), dirZ = -Math.cos(rad(70));
  const base = 1.54 * (0.8 + 0.35 * clamp(p.y / 900, 0, 1));
  const gust = 1 + 0.22 * Math.sin(t * 0.53 + 0.4) + 0.1 * Math.sin(t * 1.31);
  return out.set(dirX * base * gust, 0, dirZ * base * gust);
}

function startMission(id: MissionId, checkpoint = true): void {
  currentMission = id;
  runtime = blankRuntime(id);
  prevTouchdownRef = null;
  lastTouchdown = null;
  camMode = 0;
  camLabel.textContent = CAM_NAMES[0];
  orbitYaw = 0; orbitElev = ORBIT_ELEV_DEF;
  camSnap = true;
  controls.gearDown = true;
  controls.nacelleTarget = 90;
  controls.yaw = 0;
  yawSmoothed = 0;
  releaseHeldControls();
  appRoll = 0; appPitch = 0; touchRoll = 0; touchPitch = 0;
  resetJoystickVisual();
  accumulator = 0;
  lastFrame = performance.now();
  resultShown = false;
  lastWarnText = '';
  lastSpokenTouchdown = -1;
  window.clearTimeout(resultTimeout);
  window.clearTimeout(toastTimeout);
  toastEl.classList.add('hidden');
  resultOverlay.classList.add('hidden');
  pauseOverlay.classList.add('hidden');

  fuel=100; holdAltitude=null; lastSaveAt=0;
  const def=currentDefById(id);
  world.setNight(!!def.night);
  if(id==='hover'){
    const agl=38, trim=hoverTrimPower(agl);
    state=createState(new THREE.Vector3(PAD01_X,BASE_ELEV+GEAR_HEIGHT+agl,PAD01_Z),42,0,90,trim);
    state.onGround=false;controls.throttle=trim;runtime.stepCount=2;
  }else{
    const pos=new THREE.Vector3(PAD01_X,BASE_ELEV+GEAR_HEIGHT+.015,PAD01_Z);
    state=createState(pos,42,0,90,.1);state.onGround=true;controls.throttle=.1;
    runtime.stepCount=def.legs.length||1;
  }
  state.gearPos=1;state.gearDown=true;controls.gearDown=true;controls.nacelleTarget=90;
  $id('assistBtn').textContent='ASSIST OFF';
  updateEnv();
  updateTelemetry(state, env);
  // Snap visuals to spawn before the first frame.
  osprey.group.position.copy(state.pos);
  osprey.group.quaternion.copy(state.quat);
  osprey.update(1 / 60, poseFromState());

  appState = 'flying';
  selectedMission = id;
  menuEl.classList.add('hidden');
  hudEl.classList.remove('hidden');
  hideTiltHint();
  noSignalSince = performance.now();
  tiltHintDismissed = false;
  tiltLiveAnnounced = false;
  noSignalSince = performance.now();
  accumulator = 0;
  lastFrame = performance.now();
  lastHudUpdate = 0;
  pendingResumeToast = '';
  audio.setActive(true);
  if (inputMode === 'touch') {
    showToast(id === 'hover' ? 'FEATHER THE POWER TOGGLE TO HOLD ALTITUDE' : 'HOLD + OR − TO SET POWER', 2800);
  }
  updateInputModeUI();
  updateModeButtons();
  updateMission(0);
  updateHudSlow();
  updateHudFast();
  if (checkpoint) saveFlight();
}

function returnToMenu(): void {
  saveFlight();
  appState = 'menu';
  releaseHeldControls();
  world.setNight(false);
  window.clearTimeout(resultTimeout);
  window.clearTimeout(toastTimeout);
  resultOverlay.classList.add('hidden');
  pauseOverlay.classList.add('hidden');
  hudEl.classList.add('hidden');
  menuEl.classList.remove('hidden');
  hideTiltHint();
  runtime = blankRuntime('supply');
  prevTouchdownRef = null;
  lastTouchdown = null;
  audio.setActive(false);
  audio.update(0.1, 0, false, false);
  bestTimes = loadBest();
  renderMissions();
  updateLaunchLabel();
  updateHudVisibility();
  camSnap = true;
  window.clearTimeout(resultTimeout);
  updateInputModeUI();
  updateMenuFoot();
}

let resultShown = false;
function completeMission(): void {
  if (appState !== 'flying') return;
  runtime.done = true;
  runtime.resultAt = state.flightTime;
  appState = 'complete';
  releaseHeldControls();
  const sink = runtime.landSink || (lastTouchdown ? lastTouchdown.sinkRate : 0);
  void sink;
  if (currentMission !== 'free') saveBest(currentMission, state.flightTime);
  if(currentDefById(currentMission).legs.length){career=rewardCareer(career,currentMission,true,state.flightTime,runtime.landSink);saveCareer();}
  clearFlight();
  audio.success();
  audio.setActive(false);
  fillResult(false);
  window.clearTimeout(resultTimeout);
  resultTimeout = window.setTimeout(() => {
    if (appState === 'complete') resultOverlay.classList.remove('hidden');
  }, 520);
  updateHudSlow();
}

function handleCrash(): void {
  if (appState !== 'flying') return;
  appState = 'crashed';
  releaseHeldControls();
  if(currentDefById(currentMission).legs.length){career=rewardCareer(career,currentMission,false,state.flightTime,0);saveCareer();}
  clearFlight();
  runtime.resultAt = state.flightTime;
  audio.crash();
  audio.setActive(false);
  fillResult(true);
  window.clearTimeout(resultTimeout);
  resultTimeout = window.setTimeout(() => {
    if (appState === 'crashed') resultOverlay.classList.remove('hidden');
  }, 760);
  updateHudSlow();
}

// ---------------------------------------------------------------------------
// Simulation step
// ---------------------------------------------------------------------------
function updateEnv(): void {
  const gi = groundInfo(state.pos.x, state.pos.z, state.flightTime);
  env.groundHeight = gi.height;
  env.slope = gi.slope;
  env.onPad = gi.onPad;
  windAt(state.pos, state.flightTime, _wind);
  env.wind.copy(_wind);
}

function kbdRoll(): number {
  let v = 0;
  if (keys.has('ArrowRight') || keys.has('KeyD')) v += 1;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) v -= 1;
  return v;
}
function kbdPitch(): number {
  let v = 0;
  if (keys.has('ArrowUp') || keys.has('KeyW')) v += 1; // push / nose down
  if (keys.has('ArrowDown') || keys.has('KeyS')) v -= 1; // pull / nose up
  return v;
}
function kbdYaw(): number {
  let v = 0;
  if (yawHeld.right) v += 1;
  if (yawHeld.left) v -= 1;
  if (keys.has('KeyE')) v += 1;
  if (keys.has('KeyQ')) v -= 1;
  return clamp(v, -1, 1)*sensitivityGain(controlSensitivity.yaw);
}

function updateSteering(dt: number): void {
  tilt.update(dt);
  let r = 0, p = 0;
  if (inputMode === 'tilt') {
    if (tilt.enabled && tilt.hasSignal) { r = tilt.roll; p = tilt.forward; }
  } else {
    const gain=sensitivityGain(controlSensitivity.stick); r=touchRoll*gain; p=touchPitch*gain;
  }
  r += kbdRoll();
  p += kbdPitch();
  appRoll = clamp(r, -1, 1);
  appPitch = clamp(p, -1, 1);
  if (appState !== 'flying') return;
  const gain=sensitivityGain(controlSensitivity.throttle);
  controls.throttle=stepThrottle(controls.throttle,powerDir,dt,0.34*gain);
  if (keys.has('KeyR') || keys.has('Equal')) controls.throttle=stepThrottle(controls.throttle,1,dt,.42*gain);
  if (keys.has('KeyF') || keys.has('Minus')) controls.throttle=stepThrottle(controls.throttle,-1,dt,.42*gain);
}

function poseFromState(): OspreyPose {
  return {
    nacelleAngle: state.nacelleAngle,
    gearPos: state.gearPos,
    gearDown: state.gearDown,
    spin: 0,
    rotorPower: clamp(0.35 + state.engine * 0.65, 0, 1),
    cockpit: camMode === 1,
    rollInput: appRoll,
    pitchInput: appPitch,
    yawInput: controls.yaw,
    elapsed,
    airborne: !state.onGround && appState === 'flying',
  };
}

function simulateStep(dt: number): void {
  if (appState !== 'flying') return;
  updateEnv();
  controls.pitch = appPitch;
  controls.roll = appRoll;
  const yTarget = kbdYaw();
  // Stop applying rudder as soon as the input is released; aircraft inertia remains.
  yawSmoothed = yTarget === 0 ? 0 : yawSmoothed + (yTarget - yawSmoothed) * (1 - Math.exp(-dt * 9));
  if (Math.abs(yawSmoothed) < 0.002) yawSmoothed = 0;
  controls.yaw = yawSmoothed;

  if(holdAltitude!==null){
    if(state.onGround||state.nacelleAngle<75||controls.nacelleTarget<75||fuel<=0||keys.has('KeyR')||keys.has('KeyF')){
      holdAltitude=null;$id('assistBtn').textContent='ASSIST OFF';
    }else{
      controls.throttle=assistThrottle(hoverTrimPower(state.agl),holdAltitude,state.pos.y,state.vel.y);
      const local=state.vel.clone().applyQuaternion(state.quat.clone().invert());
      if(Math.abs(appRoll)<.06)controls.roll=clamp(-local.x*.085,-.4,.4);
      if(Math.abs(appPitch)<.06)controls.pitch=clamp(local.z*.085,-.4,.4);
    }
  }
  if(fuel<=0)controls.throttle=0;
  else if(career.condition<70&&controls.throttle>.93)controls.throttle=.93;
  const shipBefore=sitePosition('ship',state.flightTime);
  const onShip=state.onGround&&Math.hypot(state.pos.x-shipBefore.x,state.pos.z-shipBefore.z)<SITES.ship.radius+3;
  stepPhysics(state, controls, dt, env);
  if(onShip&&state.onGround){const shipAfter=sitePosition('ship',state.flightTime);state.pos.x+=shipAfter.x-shipBefore.x;state.pos.z+=shipAfter.z-shipBefore.z;}
  // Refresh clearance at the actual resulting position, not the previous tick's.
  if(!state.crashed){
    const surface=groundInfo(state.pos.x,state.pos.z,state.flightTime);
    updateAltitude(state,{groundHeight:surface.height,onPad:surface.onPad});
  }
  fuel=fuelAfter(fuel,state.engine,dt);
  if(state.onGround&&onPad01(state.pos.x,state.pos.z)&&controls.throttle<.18)fuel=Math.min(100,fuel+dt*2);
  if(state.flightTime-lastSaveAt>=AUTOSAVE_SECONDS){lastSaveAt=state.flightTime;saveFlight();}


  // Touchdown tracking
  if (state.touchdown && state.touchdown !== prevTouchdownRef) {
    prevTouchdownRef = state.touchdown;
    lastTouchdown = {
      ...state.touchdown,
      time: state.flightTime,
      x: state.pos.x,
      z: state.pos.z,
      onPad01: onPad01(state.pos.x, state.pos.z),
    };
    onTouchdown();
  }
  if (state.crashed) { handleCrash(); return; }

  runtime.maxKias = Math.max(runtime.maxKias, state.kias);
  runtime.maxAltFt = Math.max(runtime.maxAltFt, state.mslFt);
  runtime.maxG = Math.max(runtime.maxG, Math.abs(state.gLoad));
  updateMission(dt);
}

function onTouchdown(): void {
  const lt = lastTouchdown;
  if (!lt) return;
  const sink = lt.sinkRate;
  if (runtime.id === 'free' && !lt.onPad01) {
    if (state.flightTime > 2) showToast(`TOUCHDOWN · ${Math.round(sink)} FT/MIN`, 2000);
  } else if (runtime.id === 'free' && lt.onPad01) {
    const gradeText = sink < 130 ? 'TEXTBOOK LANDING' : sink < 300 ? 'CLEAN LANDING' : sink < 600 ? 'SOLID LANDING' : 'FIRM LANDING';
    if (state.flightTime > 3) { showToast(`${gradeText} · ${Math.round(sink)} FT/MIN`, 2600); audio.beep(); }
  } else if (runtime.id === 'hover' && runtime.step === 0) {
    showToast('HOLD NOT COMPLETE — LIFT OFF AND HOLD 15 S', 2400);
  } else if (runtime.id === 'hover' && runtime.step === 1) {
    if (!lt.onPad01) showToast('OFF TARGET — LIFT OFF AND LAND ON PAD 01', 2500);
    else if (sink > 600) showToast(`TOO FIRM (${Math.round(sink)} FT/MIN) — LIFT OFF AND TRY AGAIN`, 2800);
  }
  void lastSpokenTouchdown;
}

function enterStep(step: number, toast?: string): void {
  runtime.step = step;
  runtime.stepEnteredAt = state.flightTime;
  runtime.stepStartDist = 0;
  runtime.condTimer = 0;
  if (toast) { showToast(toast, 2700); audio.beep(); }
  updateHudSlow();
}

function setObjective(label: string, text: string, progress: number, targetPos: THREE.Vector3 | null, targetLabel: string, targetKind: 'pad' | ''): void {
  runtime.stepLabel = label;
  runtime.stepText = text;
  runtime.progress = clamp(progress, 0, 1);
  runtime.targetPos = targetPos;
  runtime.targetLabel = targetLabel;
  runtime.targetKind = targetKind;
}

function updateMission(dt: number): void {
  const aglFt = state.agl * 3.28084;
  switch (runtime.id) {
    case 'hover': {
      if (runtime.step === 0) {
        const padD = Math.hypot(state.pos.x - PAD01_X, state.pos.z - PAD01_Z);
        const altOk = aglFt > 26 && aglFt < 195;
        const inside = !state.onGround && padD < 26 && altOk && state.groundSpeed < 18 && state.nacelleAngle > 70;
        if (inside) {
          runtime.holdTimer += dt;
          runtime.holdOffsetSum += padD;
          runtime.holdOffsetCount += 1;
          runtime.holdOutsideTimer = 0;
        } else {
          runtime.holdOutsideTimer += dt;
          if (runtime.holdOutsideTimer > 0.6) runtime.holdTimer = Math.max(0, runtime.holdTimer - dt * 0.6);
        }
        const hold = Math.min(runtime.holdTimer, 15);
        setObjective(`HOLD ${hold.toFixed(1)} / 15.0 S`, 'Hold a steady hover over PAD 01 for 15 s', hold / 15, padTargetVec(), 'PAD 01', 'pad');
        if (runtime.holdTimer >= 15) {
          runtime.holdTimer = 15;
          enterStep(1, 'HOLD COMPLETE — SET DOWN GENTLY ON PAD 01');
        }
      } else {
        const padD = Math.hypot(state.pos.x - PAD01_X, state.pos.z - PAD01_Z);
        setObjective('STEP 2 / 2', `Set down gently on PAD 01 — ${Math.round(padD)} m to pad`, 1 - padD / 160, padTargetVec(), 'PAD 01', 'pad');
        const lt = lastTouchdown;
        const goodTouch = !!lt && lt.onPad01 && lt.time >= runtime.stepEnteredAt - 0.05 && lt.sinkRate <= 600 && Math.abs(lt.rollDeg) < 12;
        if (state.onGround && goodTouch && onPad01(state.pos.x, state.pos.z) && state.groundSpeed < 10 && state.nacelleAngle > 60) {
          runtime.landSink = lt!.sinkRate; runtime.landSpeed = lt!.groundSpeed; runtime.landOffset = Math.hypot(lt!.x - PAD01_X, lt!.z - PAD01_Z);
          completeMission();
        }
      }
      break;
    }
    default: {
      const def=currentDefById(runtime.id);
      if(!def.legs.length){setObjective('FREE FLIGHT','Explore the coast and land at any marked site.',0,null,'','');break;}
      const leg=def.legs[runtime.step];if(!leg)return;
      const site=SITES[leg.site], p=sitePosition(leg.site,state.flightTime);
      const target=new THREE.Vector3(p.x,p.y+2,p.z);
      const distance=Math.hypot(state.pos.x-p.x,state.pos.z-p.z);
      if(runtime.stepStartDist<=0)runtime.stepStartDist=Math.max(distance,1);
      const valid=qualifiesLanding({onGround:state.onGround,groundSpeed:state.groundSpeed,gearPos:state.gearPos,nacelleAngle:state.nacelleAngle,distance,radius:site.radius});
      runtime.condTimer=advanceDwell(runtime.condTimer,dt,valid,leg.hold);
      const progress=valid?.85+.15*runtime.condTimer/leg.hold:.85*clamp(1-distance/runtime.stepStartDist,0,1);
      setObjective(`STOP ${runtime.step+1} / ${def.legs.length}`,valid?`${leg.action} · ${Math.ceil(leg.hold-runtime.condTimer)} s`:`Land and stop at ${site.label} · ${distance<1000?Math.round(distance)+' m':(distance/1000).toFixed(1)+' km'}`,progress,target,site.label,'pad');
      if(runtime.condTimer>=leg.hold){
        runtime.landSink=Math.max(0,lastTouchdown?.sinkRate??0);
        runtime.landSpeed=lastTouchdown?.groundSpeed??0;runtime.landOffset=distance;
        if(runtime.step+1>=def.legs.length){showToast(leg.done,2000);completeMission();}
        else {enterStep(runtime.step+1,leg.done);saveFlight();}
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// HUD updates
// ---------------------------------------------------------------------------
let lastHudUpdate = 0;
function updateModeButtons(): void {
  document.querySelectorAll<HTMLButtonElement>('.preset').forEach(b => {
    b.classList.toggle('active', Math.abs(Number(b.dataset.nacelle) - controls.nacelleTarget) < 1);
  });
}
function updateHudVisibility(): void {
  if (appState === 'menu') hudEl.classList.add('hidden');
}

function modeInfo(): { label: string; cls: string } {
  if (state.crashed) return { label: 'LOST', cls: 'warn' };
  if (state.onGround) return { label: 'GROUND', cls: 'hover' };
  if (state.stall > 0.35 && state.aoa > 0.3 && state.nacelleAngle < 70) return { label: 'STALL', cls: 'warn' };
  if (state.nacelleAngle >= 70) return { label: 'HOVER', cls: 'hover' };
  if (state.nacelleAngle <= 20) return { label: 'FORWARD', cls: '' };
  return { label: 'CONVERSION', cls: '' };
}

function warningForState(): { text: string; danger: boolean } | null {
  if(fuel<=0)return {text:'FUEL EXHAUSTED',danger:true};
  if(fuel<15)return {text:'LOW FUEL · RETURN TO BASE',danger:false};
  if (appState !== 'flying' || state.crashed) return null;
  const aglFt = state.agl * 3.28084;
  const sinking = state.verticalSpeedFpm;
  if (!state.onGround && aglFt < 260 && sinking < -900 && state.nacelleAngle < 75) {
    return { text: 'TERRAIN — PULL UP / ADD POWER', danger: true };
  }
  if (!state.onGround && state.stall > 0.35 && state.aoa > 0.3 && state.nacelleAngle < 70 && aglFt > 20) {
    return { text: 'STALL — LOWER THE NOSE OR TILT NACELLES UP', danger: true };
  }
  if (!state.onGround && state.nacelleAngle >= 70 && aglFt < 65 && sinking < -750 && aglFt > 4) {
    return { text: 'SINK RATE — ADD POWER', danger: true };
  }
  if (!controls.gearDown && !state.onGround && aglFt < 280) {
    return { text: 'GEAR UP — LOWER GEAR', danger: false };
  }
  if (runtime.id === 'hover' && runtime.step === 0 && !state.onGround) {
    const padD = Math.hypot(state.pos.x - PAD01_X, state.pos.z - PAD01_Z);
    if (padD > 27) return { text: 'DRIFTING — TILT INTO THE WIND', danger: false };
  }
  if (state.kias > 305) {
    return { text: 'OVERSPEED — EASE OFF THE POWER', danger: false };
  }
  if (!state.onGround && state.nacelleAngle < 45 && state.kias < 125 && aglFt > 30) {
    return { text: 'LOW AIRSPEED — TILT NACELLES UP', danger: false };
  }
  return null;
}

function updateHudSlow(): void {
  if (appState === 'menu') return;
  const mode = modeInfo();
  $id('spdValue').textContent = String(Math.round(state.kias));
  $id('spdSub').textContent = `GS ${Math.round(state.groundSpeed)} kt`;
  $id('altValue').textContent = String(Math.max(0,Math.round(state.agl * 3.28084)));
  $id('altSub').textContent = `MSL ${Math.round(state.mslFt)} ft`;
  $id('vsValue').textContent = `${state.verticalSpeedFpm > 0 ? '+' : ''}${Math.round(state.verticalSpeedFpm / 10) * 10}`;
  $id('aoaValue').textContent = `${(state.aoa * 180 / Math.PI).toFixed(1)}°`;
  $id('gValue').textContent = state.gLoad.toFixed(1);
  const fm = $id('flightMode');
  fm.textContent = mode.label;
  fm.className = `flight-mode ${mode.cls}`;
  const modeText = state.onGround ? 'WEIGHT ON WHEELS' : `${mode.label} · ${Math.round(state.agl * 3.28084)} FT AGL`;
  $id('hudMission').textContent = currentDefById(currentMission).title;
  $id('hudPhase').textContent = state.crashed ? 'AIRFRAME LOST' : modeText;
  $id('flightReadout').textContent=`FUEL ${Math.round(fuel)}% · ${Math.round(fps)} FPS`;
  if (appState === 'crashed' && lastPhaseText !== 'crashed') { $id('hudPhase').textContent = 'FLIGHT TERMINATED'; }
  lastPhaseText = appState;

  $id('powerValue').textContent = `${Math.round(controls.throttle * 100)}%`;
  $id('torqueValue').textContent = `${Math.round(state.torquePct)}%`;
  $id('nacelleValue').textContent = `${Math.round(state.nacelleAngle)}°`;

  // Preset buttons reflect the selected target.
  updateModeButtons();

  // Nacelle status
  const ns = $id('nacelleStatus');
  if (state.nacelleMoving) {
    ns.textContent = controls.nacelleTarget >= 89 ? 'TILT UP' : controls.nacelleTarget <= 1 ? 'TILT FWD' : 'CONVERT';
  } else {
    ns.textContent = state.nacelleAngle >= 75 ? 'HOVER' : state.nacelleAngle <= 20 ? 'FORWARD' : 'CONVERSION';
  }

  // Gear button
  const gb = $id('gearBtn');
  gb.classList.toggle('gear-up', !(controls.gearDown));

  // Objective
  $id('objStep').textContent = runtime.stepLabel;
  $id('objText').textContent = runtime.stepText;
  $id('objTimer').textContent = fmtTime(state.flightTime);
  $id('objBar').style.width = `${Math.round(runtime.progress * 100)}%`;

  // Warnings
  const w = warningForState();
  if (w) {
    if (w.text !== lastWarnText) {
      warningEl.textContent = w.text;
      warningEl.className = `warning${w.danger ? '' : ' caution'}`;
      lastWarnText = w.text;
    }
    warningEl.classList.remove('hidden');
    if (w.danger && elapsed - lastWarnBeep > 2.2 && state.flightTime > 1) {
      audio.beep(); lastWarnBeep = elapsed;
    }
  } else {
    warningEl.classList.add('hidden');
    lastWarnText = '';
  }
  hudSlowUnlocked = true;
  void hudSlowUnlocked;
}

function currentDefById(id: MissionId): MissionDef { return MISSIONS.find(m => m.id === id)!; }

function updateHudFast(): void {
  if (appState === 'menu') return;
  // Actual power meter (the throttle rocker is independent).
  const pct = clamp(controls.throttle, 0, 1) * 100;
  $id('throttleFill').style.height = `${pct}%`;
  // Nacelle bar
  const np = clamp(state.nacelleAngle / 90, 0, 1) * 100;
  $id('nacelleFill').style.width = `${np}%`;
  $id('nacelleThumb').style.left = `${np}%`;
}

function drawCompass(): void {
  const c = compassCanvas;
  const wCss = c.clientWidth, hCss = c.clientHeight;
  if (wCss < 10) return;
  const dpr = Math.min(window.devicePixelRatio || 1, quality==='low'?.8:quality==='high'?2:1.25);
  const bw = Math.round(wCss * dpr), bh = Math.round(hCss * dpr);
  if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, wCss, hCss);
  const hdg = state.heading;
  const ppd = wCss / 108;
  const span = 52;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const start = Math.floor((hdg - span) / 5) * 5;
  for (let d = start; d <= hdg + span; d += 5) {
    const dn = ((d % 360) + 360) % 360;
    const delta = d - hdg;
    if (Math.abs(delta) > span) continue;
    const x = wCss / 2 + delta * ppd;
    const fade = 1 - Math.pow(Math.abs(delta) / span, 2.2) * 0.78;
    const major = dn % 10 === 0;
    ctx.globalAlpha = fade * (major ? 0.95 : 0.55);
    ctx.strokeStyle = major ? '#dfeee6' : '#a6bcb0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, hCss - (major ? 18 : 14));
    ctx.lineTo(x, hCss - (major ? 10 : 12));
    ctx.stroke();
    if (dn % 30 === 0) {
      const labels: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
      const isCard = labels[dn] !== undefined;
      ctx.fillStyle = isCard ? '#ffb44a' : '#e9f1eb';
      ctx.font = `${isCard ? '700 13px' : '500 10px'} "Barlow Condensed", sans-serif`;
      ctx.globalAlpha = fade;
      ctx.fillText(isCard ? labels[dn] : String(Math.round(dn / 10)).padStart(2, '0'), x, 14);
    } else if (dn % 10 === 0) {
      ctx.fillStyle = '#c4d4ca';
      ctx.font = '400 8px "IBM Plex Mono", monospace';
      ctx.globalAlpha = fade * 0.75;
      ctx.fillText(String(Math.round(dn / 10)) + '', x, 24);
    }
  }
  ctx.globalAlpha = 1;
  // Center pointer and current heading box
  ctx.fillStyle = '#ffb44a';
  ctx.beginPath();
  ctx.moveTo(wCss / 2, hCss - 3);
  ctx.lineTo(wCss / 2 - 5.5, hCss - 11);
  ctx.lineTo(wCss / 2 + 5.5, hCss - 11);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(6,11,13,0.8)';
  ctx.fillRect(wCss / 2 - 19, hCss - 33, 38, 17);
  ctx.strokeStyle = 'rgba(255,180,74,0.45)'; ctx.lineWidth = 1;
  ctx.strokeRect(wCss / 2 - 18.5, hCss - 32.5, 37, 16);
  ctx.fillStyle = '#ffcf7a';
  ctx.font = '600 11px "IBM Plex Mono", monospace';
  ctx.fillText(String(Math.round(hdg) % 360).padStart(3, '0'), wCss / 2, hCss - 23.5);
}

function drawFlightHud(): void {
  const w = window.innerWidth, h = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, quality==='low'?.8:quality==='high'?2:1.25);
  if (hudCanvas.width !== Math.round(w * dpr) || hudCanvas.height !== Math.round(h * dpr)) {
    hudCanvas.width = Math.round(w * dpr);
    hudCanvas.height = Math.round(h * dpr);
  }
  const ctx = hudCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (appState === 'menu') return;

  const cx = w / 2, cy = h * 0.455;
  const scale = clamp(h / 720, 0.82, 1.12);
  const hudCol = '134,247,193';
  const amber = '255,180,74';
  const ladderAlpha = camMode === 1 ? 0.88 : camMode === 0 ? 0.27 : 0.16;

  // ---------------- Pitch ladder ----------------
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, h * 0.16, w, h * (camMode === 1 ? 0.58 : 0.44));
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-state.roll);
  const K = 4.4 * scale;
  const pitchDeg = (state.pitch * 180) / Math.PI;
  ctx.lineWidth = 1.4;
  ctx.font = '500 9px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let d = -30; d <= 30; d += 5) {
    const y = (pitchDeg - d) * K;
    if (Math.abs(y) > h * 0.24) continue;
    const major = d % 10 === 0;
    const half = (d === 0 ? 190 : major ? 72 : 42) * scale;
    ctx.strokeStyle = `rgba(${hudCol},${ladderAlpha * (d === 0 ? 1 : 0.8)})`;
    ctx.fillStyle = `rgba(${hudCol},${ladderAlpha * 0.85})`;
    ctx.setLineDash(d < 0 ? [7, 5] : []);
    ctx.beginPath();
    if (d === 0) {
      ctx.moveTo(-half, y); ctx.lineTo(-38 * scale, y);
      ctx.moveTo(38 * scale, y); ctx.lineTo(half, y);
    } else {
      ctx.moveTo(-half, y); ctx.lineTo(-14 * scale, y);
      ctx.moveTo(14 * scale, y); ctx.lineTo(half, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (major && d !== 0) {
      const label = String(Math.abs(d));
      ctx.fillText(label, -(half + 11 * scale), y);
      ctx.fillText(label, half + 11 * scale, y);
    }
    if (d !== 0) {
      // short end ticks pointing toward the horizon
      const tick = d > 0 ? 6 * scale : -6 * scale;
      ctx.beginPath();
      ctx.moveTo(-half, y); ctx.lineTo(-half, y + tick);
      ctx.moveTo(half, y); ctx.lineTo(half, y + tick);
      ctx.stroke();
    }
  }
  ctx.restore();

  // ---------------- Aircraft reference symbol ----------------
  ctx.save();
  ctx.strokeStyle = `rgba(${hudCol},${camMode === 1 ? 1 : 0.86})`;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'miter';
  const bw = 38 * scale;
  ctx.beginPath();
  ctx.moveTo(cx - bw, cy); ctx.lineTo(cx - 12, cy); ctx.lineTo(cx - 7, cy + 6);
  ctx.moveTo(cx + bw, cy); ctx.lineTo(cx + 12, cy); ctx.lineTo(cx + 7, cy + 6);
  ctx.stroke();
  ctx.fillStyle = `rgba(${hudCol},0.95)`;
  ctx.beginPath(); ctx.arc(cx, cy, 2.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // ---------------- Flight path marker (velocity vector) ----------------
  if (state.tas > 10 && !state.crashed) {
    _v1.copy(state.vel).normalize().multiplyScalar(600).add(camera.position);
    projectPoint(_v1, w, h, true, (sx, sy, onScreen) => {
      if (!onScreen) return;
      const dx = sx - cx, dy = sy - cy;
      if (dx * dx + dy * dy > (Math.min(w, h) * 0.42) ** 2) return;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,207,122,0.92)';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(sx, sy, 6.2, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx - 6.2, sy); ctx.lineTo(sx - 17, sy);
      ctx.moveTo(sx + 6.2, sy); ctx.lineTo(sx + 17, sy);
      ctx.moveTo(sx, sy - 6.2); ctx.lineTo(sx, sy - 13);
      ctx.stroke();
      ctx.restore();
    });
  }

  // ---------------- Target marker ----------------
  if (runtime.targetPos && (appState === 'flying' || appState === 'complete') && runtime.targetKind) {
    drawTargetMarker(ctx, w, h, cx, cy, runtime.targetPos, runtime.targetLabel, runtime.targetKind === 'pad');
  }
}

const _proj = new THREE.Vector3(), _camSpace = new THREE.Vector3(), _camInv = new THREE.Quaternion();
function projectPoint(worldPos: THREE.Vector3, w: number, h: number, _raw: boolean, cb: (sx: number, sy: number, onScreen: boolean) => void): void {
  _camSpace.copy(worldPos).applyMatrix4(camera.matrixWorldInverse);
  const inFront = _camSpace.z < -0.1;
  _proj.copy(worldPos).project(camera);
  let sx = (_proj.x * 0.5 + 0.5) * w;
  let sy = (-_proj.y * 0.5 + 0.5) * h;
  const onScreen = inFront && sx > 6 && sx < w - 6 && sy > 6 && sy < h - 6;
  if (!inFront) {
    // Direction-only hint for targets behind the camera.
    const dx = _camSpace.x, dy = -_camSpace.y;
    const len = Math.hypot(dx, dy) || 1;
    sx = w / 2 + (dx / len) * w * 2;
    sy = h / 2 + (dy / len) * h * 2;
  }
  cb(sx, sy, onScreen);
}

function drawTargetMarker(ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cy: number, target: THREE.Vector3, label: string, isPad: boolean): void {
  const deckH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--deck-h')) || 168;
  const L = 46, R = w - 46, T = 142, B = h - deckH - 86;
  _camSpace.copy(target).applyMatrix4(camera.matrixWorldInverse);
  _proj.copy(target).project(camera);
  const inFront = _camSpace.z < -0.1;
  let dx: number, dy: number;
  if (inFront) {
    dx = _camSpace.x; dy = -_camSpace.y;
  } else {
    dx = _camSpace.x; dy = -_camSpace.y;
  }
  const ndcX = (_proj.x * 0.5 + 0.5) * w;
  const ndcY = (-_proj.y * 0.5 + 0.5) * h;
  let mx: number, my: number, offscreen = false;
  const margin = 30;
  if (inFront && ndcX > L + margin && ndcX < R - margin && ndcY > T + margin && ndcY < B - margin) {
    mx = ndcX; my = ndcY;
  } else {
    offscreen = true;
    let vx = dx, vy = dy;
    const len = Math.hypot(vx, vy);
    if (len < 1e-5) { vx = 0; vy = -1; } else { vx /= len; vy /= len; }
    // Start from the HUD optical center and find the nearest frame edge.
    let t = Infinity;
    if (vx > 1e-4) t = Math.min(t, (R - margin * 0.4 - cx) / vx);
    if (vx < -1e-4) t = Math.min(t, (L + margin * 0.4 - cx) / vx);
    if (vy > 1e-4) t = Math.min(t, (B - margin * 0.4 - cy) / vy);
    if (vy < -1e-4) t = Math.min(t, (T + margin * 0.4 - cy) / vy);
    if (!isFinite(t) || t <= 0) t = 40;
    mx = cx + vx * t;
    my = cy + vy * t;
  }
  const dist = state.pos.distanceTo(target);
  const color = isPad ? '134,247,193' : '255,180,74';
  const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.2);
  ctx.save();
  // Bracket
  const s = 26;
  ctx.strokeStyle = `rgba(${color},${offscreen ? 0.9 : 0.95})`;
  ctx.lineWidth = 2;
  const c = s + (offscreen ? 0 : (1 - pulse) * 6);
  ctx.beginPath();
  for (const [ox, oy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    ctx.moveTo(mx + ox * c, my + oy * (c - 11));
    ctx.lineTo(mx + ox * c, my + oy * c);
    ctx.lineTo(mx + ox * (c - 11), my + oy * c);
  }
  ctx.stroke();
  if (offscreen) {
    // Arrowhead on the edge pointing toward the target
    const ang = Math.atan2(my - cy, mx - cx);
    ctx.translate(mx, my);
    ctx.rotate(ang);
    ctx.fillStyle = `rgba(${color},0.95)`;
    ctx.beginPath();
    ctx.moveTo(34, 0); ctx.lineTo(20, -8); ctx.lineTo(20, 8);
    ctx.closePath(); ctx.fill();
    ctx.rotate(-ang);
    ctx.translate(-mx, -my);
  } else {
    // Center dot / diamond for pads
    ctx.fillStyle = `rgba(${color},${0.55 + pulse * 0.4})`;
    if (isPad) {
      ctx.beginPath(); ctx.moveTo(mx, my - 6); ctx.lineTo(mx + 6, my); ctx.lineTo(mx, my + 6); ctx.lineTo(mx - 6, my); ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(mx, my, 3.4, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Labels
  const distText = dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(2)} km`;
  ctx.font = '600 10px "IBM Plex Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const labelY = clamp(my - 44, T - 8, B + 20);
  const subY = clamp(my + 44, T + 12, B + 16);
  const tw = ctx.measureText(label).width + 12;
  ctx.fillStyle = 'rgba(6,11,13,0.72)';
  ctx.fillRect(mx - tw / 2, labelY - 9, tw, 17);
  ctx.fillStyle = `rgba(${color},0.98)`;
  ctx.fillText(label, mx, labelY);
  ctx.font = '500 9px "IBM Plex Mono", monospace';
  const sw = ctx.measureText(distText).width + 10;
  ctx.fillStyle = 'rgba(6,11,13,0.62)';
  ctx.fillRect(mx - sw / 2, subY - 8, sw, 15);
  ctx.fillStyle = 'rgba(235,243,236,0.92)';
  ctx.fillText(distText, mx, subY);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
const menuCamPos = new THREE.Vector3();
const menuCamTarget = new THREE.Vector3();

function updateMenuCamera(dt: number): void {
  const aspect = camera.aspect;
  const R = clamp(25 + (1 / aspect - 1) * 13, 22, 40);
  const ang = 0.55 + elapsed * 0.085;
  const targetX = showcasePos.x, targetY = showcasePos.y + 1.3, targetZ = showcasePos.z - 0.8;
  menuCamTarget.set(targetX, targetY, targetZ);
  menuCamPos.set(targetX + Math.sin(ang) * R, showcasePos.y + 4.8 + Math.sin(elapsed * 0.19) * 0.7, targetZ + Math.cos(ang) * R);
  if (camSnap) { camPos.copy(menuCamPos); camTarget.copy(menuCamTarget); camSnap = false; }
  else {
    const k = 1 - Math.exp(-dt * 3.5);
    camPos.lerp(menuCamPos, k); camTarget.lerp(menuCamTarget, k);
  }
  camera.up.set(0, 1, 0);
  camera.position.copy(camPos);
  camera.lookAt(camTarget);
  camera.fov = aspect < 0.75 ? 40 : 44;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

function updateCamera(dt: number): void {
  if (appState === 'menu') { updateMenuCamera(dt); return; }
  const aspect = camera.aspect;
  const q = state.quat;
  if (camMode === CAM_COCKPIT) {
    _v1.set(0, 0.62, -5.72).applyQuaternion(q).add(state.pos);
    camera.position.copy(_v1);
    camera.quaternion.copy(q);
    const V = state.tas;
    const shake = 0.0012 + 0.0022 * clamp(V / 140, 0, 1) + (state.stall > 0.3 ? 0.004 : 0);
    _e1.set(Math.sin(elapsed * 41) * shake - 0.015, Math.sin(elapsed * 33 + 0.8) * shake, Math.sin(elapsed * 27) * shake * 0.6);
    _q1.setFromEuler(_e1);
    camera.quaternion.multiply(_q1);
    camera.fov = aspect < 0.78 ? 82 : 72;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    camSnap = true; // returning to chase should snap back cleanly on next switch
    return;
  }
  const pf = clamp(0.95 / aspect, 1, 2.15);
  const portrait = aspect < 0.78;
  // Pull the camera back and slightly up when the proprotors swing forward,
  // otherwise the two vertical rotor discs fill the screen from behind.
  const nacFwd = clamp(1 - state.nacelleAngle / 68, 0, 1);
  if (camMode === CAM_TOP) {
    // Overhead map-style view. The nose points up on screen.
    const fwd = _v1.set(0, 0, -1).applyQuaternion(q);
    const fh = Math.hypot(fwd.x, fwd.z) || 1;
    const h = (portrait ? 92 : 64) * (1 + 0.12 * nacFwd);
    camera.position.set(state.pos.x, state.pos.y + h, state.pos.z);
    camera.up.set(fwd.x / fh, 0, fwd.z / fh);
    _v2.copy(state.pos);
    camera.lookAt(_v2);
    camera.fov = portrait ? 58 : 48;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    camSnap = true; // snap cleanly when switching back to a chase view
    return;
  }
  let fovBase: number, smooth: number, upBlend: number;
  if (camMode === CAM_ORBIT) {
    // Free-look orbit around the aircraft, aligned to its heading.
    // Drag to turn; double-tap to re-center behind the aircraft.
    const fwd = _v2.set(0, 0, -1).applyQuaternion(q);
    const yaw = Math.atan2(fwd.x, -fwd.z);
    const a = yaw + orbitYaw;
    const dist = (portrait ? 24 : 18.5) * (1 + 0.3 * nacFwd) + 1.6 * pf;
    const ce = Math.cos(orbitElev), se = Math.sin(orbitElev);
    _v1.set(-Math.sin(a) * dist * ce, se * dist + 1.1, Math.cos(a) * dist * ce).add(state.pos);
    _v2.set(0, 0.9, 0).add(state.pos);
    fovBase = portrait ? 68 : 56;
    smooth = 7.5; upBlend = 0;
  } else if (camMode === 0) {
    _v1.set(0.9 * nacFwd, 2.9 + 0.75 * pf + 1.2 * nacFwd, 17.2 * (0.82 + 0.52 * pf) * (1 + 0.4 * nacFwd)).applyQuaternion(q).add(state.pos);
    _v2.set(0, 0.9, -3.0 - 2.2 * nacFwd).applyQuaternion(q).add(state.pos);
    fovBase = portrait ? 70 : 57;
    smooth = 6.0; upBlend = 0.32;
  } else {
    _v1.set(4.2 + 2.2 * nacFwd, 6.8 + 1.4 * pf + 1.3 * nacFwd, 29.0 * (0.82 + 0.56 * pf) * (1 + 0.24 * nacFwd)).applyQuaternion(q).add(state.pos);
    _v2.set(0, 0.4, -1.0 - 1.5 * nacFwd).applyQuaternion(q).add(state.pos);
    fovBase = portrait ? 60 : 51;
    smooth = 3.6; upBlend = 0.18;
  }
  const acUp = _tmpUp.set(0, 1, 0).applyQuaternion(q);
  const desiredUp = _tmpUp2.set(0, 1, 0).lerp(acUp, upBlend).normalize();
  if (camSnap) {
    camPos.copy(_v1); camTarget.copy(_v2); camUp.copy(desiredUp);
    camSnap = false;
  } else {
    const k = 1 - Math.exp(-dt * smooth);
    camPos.lerp(_v1, k);
    camTarget.lerp(_v2, 1 - Math.exp(-dt * (smooth + 1.5)));
    camUp.lerp(desiredUp, 1 - Math.exp(-dt * 4.5)).normalize();
  }
  camera.position.copy(camPos);
  const V = state.tas;
  const shake = 0.008 + 0.03 * clamp(V / 140, 0, 1) + state.stall * 0.045;
  camera.position.x += Math.sin(elapsed * 31.0) * shake * 0.55;
  camera.position.y += Math.sin(elapsed * 27.3 + 1.2) * shake * 0.65;
  camera.up.copy(camUp);
  camera.lookAt(camTarget);
  camera.fov += (fovBase - camera.fov) * (1 - Math.exp(-dt * 4.5));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
const _tmpUp = new THREE.Vector3(), _tmpUp2 = new THREE.Vector3();

// ---------------------------------------------------------------------------
// Result modal
// ---------------------------------------------------------------------------
function gradeFromScore(score: number): string {
  if (score >= 93) return 'S';
  if (score >= 82) return 'A';
  if (score >= 70) return 'B';
  return 'C';
}

function crashTip(reason: string): string {
  if (/sink rate/i.test(reason)) return 'Next time, add power to slow the sink below 700 ft/min before touchdown.';
  if (/sea/i.test(reason)) return 'Keep the aircraft over land. Watch the horizon and the altimeter.';
  if (/gear/i.test(reason)) return 'Tap GEAR to lower the wheels before final approach. Hover first, then set down.';
  if (/terrain/i.test(reason)) return 'Land on flat ground or Pad 01. Climb before flying toward the hills.';
  if (/wingtip/i.test(reason)) return 'Level the wings with small tilt inputs before touchdown.';
  if (/fuselage/i.test(reason)) return 'Keep the nose level in the flare. Use small pitch inputs.';
  return 'Make small inputs. Re-center the tilt with ZERO TILT in the pause menu, and use the touch stick if needed.';
}

function fillResult(failed: boolean): void {
  const kicker = $id('resultKicker');
  const title = $id('resultTitle');
  const desc = $id('resultDesc');
  const gradeEl = $id('resultGrade') as HTMLElement;
  const timeEl = $id('resultTime');
  const topEl = $id('resultMetaTop');
  const subEl = $id('resultMetaSub');
  const statsEl = $id('resultStats');
  const def = currentDefById(currentMission);
  const time = state.flightTime;
  const avgOffset = runtime.holdOffsetCount > 0 ? runtime.holdOffsetSum / runtime.holdOffsetCount : 0;
  const stat = (label: string, value: string) => `<div class="rstat"><small>${label}</small><b>${value}</b></div>`;
  let rows: [string, string][] = [];
  gradeEl.classList.toggle('bad', failed);
  topEl.textContent = 'FLIGHT TIME';
  timeEl.textContent = fmtTime(time);

  if (failed) {
    kicker.textContent = 'FLIGHT TERMINATED';
    title.textContent = 'AIRFRAME LOST';
    desc.textContent = `${state.crashReason}. ${crashTip(state.crashReason)}`;
    gradeEl.textContent = 'X';
    gradeEl.classList.add('bad');
    subEl.textContent = `${def.title} · ATTEMPT ENDED`;
    rows = [
      ['TOP SPEED', `${Math.round(runtime.maxKias)} KIAS`],
      ['PEAK ALTITUDE', `${Math.round(runtime.maxAltFt)} ft`],
      ['MISSION', def.title],
      ['DISTANCE', `${(state.distance / 1000).toFixed(1)} km FLOWN`],
    ];
  } else {
    let score = 70;
    let subtitle = '';
    if (currentMission === 'hover') {
      const sink = runtime.landSink;
      score = 66 + clamp(22 - avgOffset * 0.45, 0, 22) + clamp(12 - Math.max(0, sink - 40) * 0.04, 0, 12);
      kicker.textContent = 'MISSION COMPLETE';
      title.textContent = 'HOVER QUALIFIED';
      desc.textContent = 'Fifteen seconds of stable hover, then a controlled vertical landing. The proprotors did the work.';
      subtitle = `HOVER TRIAL · AVG OFFSET ${avgOffset.toFixed(1)} M · LANDING ${Math.round(sink)} FT/MIN`;
      rows = [
        ['AVG HOLD OFFSET', `${avgOffset.toFixed(1)} m`],
        ['TOUCHDOWN SINK', `${Math.round(sink)} ft/min`],
        ['TOUCHDOWN SPEED', `${Math.round(runtime.landSpeed)} kt`],
        ['PEAK ALTITUDE', `${Math.round(runtime.maxAltFt)} ft`],
      ];
    } else {
      score=68+clamp(22-runtime.landSink*.025,0,22)+clamp(fuel/8,0,10);
      kicker.textContent='CONTRACT COMPLETE';title.textContent=def.title+' COMPLETE';
      desc.textContent='All required landings and ground transfers completed.';
      subtitle=`+${def.reward} CR · ${def.legs.length} STOPS COMPLETE`;
      rows=[['CREDITS EARNED',`${def.reward} CR`],['FUEL REMAINING',`${Math.round(fuel)}%`],['LAST TOUCHDOWN',`${Math.round(runtime.landSink)} ft/min`],['AIRFRAME',`${Math.round(career.condition)}%`]];
    }
    const g = gradeFromScore(score);
    gradeEl.textContent = g;
    gradeEl.classList.remove('bad');
    subEl.textContent = subtitle;
  }
  statsEl.innerHTML = rows.map(([a, b]) => stat(a, b)).join('');
}

// ---------------------------------------------------------------------------
// Tilt hint / signal watch
// ---------------------------------------------------------------------------
const TILT_HINT_HTML = `<b>NO TILT DATA YET</b><span>Hold the phone upright. If motion access was blocked, allow motion for this page. You can also switch to the on-screen touch stick.</span><div class="hint-actions"><button type="button" id="hintTouch">USE TOUCH STICK</button><button type="button" id="hintRetry" class="ghost">RETRY MOTION</button><button type="button" id="hintDismiss" class="ghost">DISMISS</button></div>`;
function showTiltHint(): void {
  if (tiltHint.dataset.built !== '1') {
    tiltHint.innerHTML = TILT_HINT_HTML;
    tiltHint.dataset.built = '1';
    $id('hintTouch').addEventListener('click', async () => {
      await setInputMode('touch', false);
      hideTiltHint();
      showToast('TOUCH STICK ACTIVE — USE THE JOYSTICK TO STEER', 2600);
    });
    $id('hintRetry').addEventListener('click', async () => {
      tilt.disable();
      const ok = await enableTilt();
      if (ok) {
        noSignalSince = performance.now();
        tiltHintDismissed = false;
        hideTiltHint();
        showToast('MOTION REQUESTED — HOLD PHONE UPRIGHT', 2200);
      } else {
        showToast('MOTION ACCESS BLOCKED — TRY THE TOUCH STICK', 2600);
      }
    });
    $id('hintDismiss').addEventListener('click', () => {
      tiltHintDismissed = true;
      hideTiltHint();
    });
  }
  tiltHint.classList.remove('hidden');
}
function hideTiltHint(): void { tiltHint.classList.add('hidden'); }

function updateTiltHint(now: number): void {
  if (appState !== 'flying' || inputMode !== 'tilt') {
    if (!tiltHint.classList.contains('hidden')) hideTiltHint();
    return;
  }
  const live = tilt.enabled && tilt.hasSignal;
  if (live) {
    if (!tiltHint.classList.contains('hidden')) hideTiltHint();
    if (!tiltLiveAnnounced) {
      tiltLiveAnnounced = true;
      showToast('TILT CONTROL LIVE', 2600);
    }
    return;
  }
  if (noSignalSince <= 0) noSignalSince = now;
  if (!tiltHintDismissed && now - noSignalSince > 3200 && tiltHint.classList.contains('hidden')) {
    showTiltHint();
  }
}

// ---------------------------------------------------------------------------
// Joystick, self-centering toggles and manual nacelle slider
// ---------------------------------------------------------------------------
const joystickEl = $id('joystick');
const joyKnobEl = $id('joyKnob');
let joyPointer: number | null = null;
let joyMax = 34;
let powerPointer: number|null=null;
let powerDir: ToggleDirection=0;
function setPowerDirection(dir:ToggleDirection):void {
  if(dir===powerDir)return;
  powerDir=dir;
  const rocker=$id('powerToggle');
  rocker.dataset.direction=String(dir);
  rocker.setAttribute('aria-valuenow',String(dir));
  rocker.setAttribute('aria-valuetext',dir===1?'Increasing power':dir===-1?'Decreasing power':'Neutral');
  if(dir!==0){
    holdAltitude=null;$id('assistBtn').textContent='ASSIST OFF';
    controls.throttle=stepThrottle(controls.throttle,dir,0.02,sensitivityGain(controlSensitivity.throttle));
    audio.click();
  }
}
let nacellePointer: number | null = null;

function resetJoystickVisual(): void {
  joyKnobEl.style.transform = 'translate(0px, 0px)';
}
function updateJoystickFromPointer(e: PointerEvent): void {
  const r = joystickEl.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  joyMax = Math.max(20, r.width / 2 - 26);
  let dx = e.clientX - cx, dy = e.clientY - cy;
  const len = Math.hypot(dx, dy);
  if (len > joyMax) { dx = (dx / len) * joyMax; dy = (dy / len) * joyMax; }
  touchRoll = dx / joyMax;
  touchPitch = -dy / joyMax;
  joyKnobEl.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
}
function bindJoystick(): void {
  joystickEl.addEventListener('pointerdown', (e) => {
    if (inputMode !== 'touch' || appState !== 'flying') return;
    e.preventDefault();
    joyPointer = e.pointerId;
    joystickEl.setPointerCapture(e.pointerId);
    updateJoystickFromPointer(e);
  });
  joystickEl.addEventListener('pointermove', (e) => {
    if (joyPointer !== e.pointerId) return;
    e.preventDefault();
    updateJoystickFromPointer(e);
  });
  const end = (e: PointerEvent) => {
    if (joyPointer !== e.pointerId) return;
    joyPointer = null;
    touchRoll = 0; touchPitch = 0;
    resetJoystickVisual();
  };
  joystickEl.addEventListener('pointerup', end);
  joystickEl.addEventListener('pointercancel', end);
  joystickEl.addEventListener('lostpointercapture', end);
}

function bindPowerToggle(): void {
  const rocker=$id('powerToggle');
  const direction=(e:PointerEvent)=>{
    const bounds=rocker.getBoundingClientRect();
    return toggleDirection((e.clientY-bounds.top)/Math.max(1,bounds.height));
  };
  rocker.addEventListener('pointerdown',e=>{
    if(appState!=='flying'||powerPointer!==null)return;
    e.preventDefault();
    powerPointer=e.pointerId;
    rocker.setPointerCapture(e.pointerId);
    setPowerDirection(direction(e));
  });
  rocker.addEventListener('pointermove',e=>{
    if(e.pointerId!==powerPointer)return;
    e.preventDefault();
    setPowerDirection(direction(e));
  });
  const end=(e:PointerEvent)=>{
    if(e.pointerId!==powerPointer)return;
    powerPointer=null;
    setPowerDirection(0);
  };
  rocker.addEventListener('pointerup',end);
  rocker.addEventListener('pointercancel',end);
  rocker.addEventListener('lostpointercapture',end);
  rocker.addEventListener('keydown',e=>{
    if(appState!=='flying'||(e.key!=='ArrowUp'&&e.key!=='ArrowDown'))return;
    e.preventDefault();e.stopPropagation();
    if(powerPointer===null)setPowerDirection(e.key==='ArrowUp'?1:-1);
  });
  rocker.addEventListener('keyup',e=>{
    if(e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;
    e.preventDefault();e.stopPropagation();
    if(powerPointer===null)setPowerDirection(0);
  });
  rocker.addEventListener('blur',()=>{if(powerPointer===null)setPowerDirection(0);});
}

function bindNacelleSlider(): void {
  const slide = $id('nacelleSlide');
  const track = $id('nacelleTrack');
  // Relative drag: the angle changes by the finger travel times the sensitivity
  // gain. At STANDARD, one full track width of travel sweeps 0-90 degrees.
  let dragX = 0, dragDeg = 90, dragWidth = 1;
  const applyDeg = (deg: number) => {
    const d = clamp(Math.round(deg), 0, 90);
    controls.nacelleTarget = d;
    updateModeButtons();
  };
  slide.addEventListener('pointerdown', (e) => {
    if (appState !== 'flying' || nacellePointer !== null) return;
    e.preventDefault();
    nacellePointer = e.pointerId;
    slide.setPointerCapture(e.pointerId);
    slide.classList.add('dragging');
    dragX = e.clientX;
    dragDeg = controls.nacelleTarget;
    dragWidth = Math.max(1, track.getBoundingClientRect().width);
  });
  slide.addEventListener('pointermove', (e) => {
    if (nacellePointer !== e.pointerId) return;
    e.preventDefault();
    const gain = sensitivityGain(nacelleSensitivity);
    applyDeg(dragDeg + ((e.clientX - dragX) / dragWidth) * 90 * gain);
  });
  const end = (e: PointerEvent) => {
    if (nacellePointer !== e.pointerId) return;
    nacellePointer = null;
    slide.classList.remove('dragging');
  };
  slide.addEventListener('pointerup', end);
  slide.addEventListener('pointercancel', end);
  slide.addEventListener('lostpointercapture', end);
}

function releaseHeldControls(): void {
  keys.clear();
  resetYawLeft(); resetYawRight();
  yawHeld.left = yawHeld.right = false;
  yawSmoothed = 0; controls.yaw = 0;
  powerPointer=null;setPowerDirection(0);
  joyPointer=null;touchRoll=0;touchPitch=0;resetJoystickVisual();
  nacellePointer = null;
  $id('nacelleSlide').classList.remove('dragging');
}

function zeroTilt(): void {
  pendingNeutralSave = true;
  tilt.zero();
  noSignalSince = performance.now();
  updateHudFast();
}
function recenterCamera(fromTap = false): void {
  orbitYaw = 0;
  orbitElev = ORBIT_ELEV_DEF;
  camSnap = true;
  if (fromTap) audio.click();
  showToast('CAMERA RE-CENTERED', 1200);
}

// Drag on the open view to look around in ORBIT, double-tap the open view to
// re-center the camera in any view. Taps on HUD controls are ignored.
function bindCameraGestures(): void {
  const UI_BLOCK = '.top-actions, .deck, .modal, .menu, .tilt-hint, button';
  const blocked = (t: EventTarget | null) => t instanceof Element && !!t.closest(UI_BLOCK);
  const TAP_MS = 330, TAP_PX = 36, MOVE_PX = 12;
  let tapPointer: number | null = null, tapX = 0, tapY = 0;
  let lastTapAt = -1, lastTapX = 0, lastTapY = 0;
  let orbitPointer: number | null = null, orbitX = 0, orbitY = 0;

  window.addEventListener('pointerdown', (e) => {
    if (appState !== 'flying' || !e.isPrimary) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (blocked(e.target)) { lastTapAt = -1; tapPointer = null; orbitPointer = null; return; }
    const now = performance.now();
    const isDouble = lastTapAt > 0 && now - lastTapAt < TAP_MS &&
      Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < TAP_PX;
    lastTapAt = -1;
    if (isDouble) {
      tapPointer = null;
      recenterCamera(true);
      // Keep following the finger so a drag that starts on the second tap still works.
      if (camMode === CAM_ORBIT) {
        e.preventDefault();
        orbitPointer = e.pointerId; orbitX = e.clientX; orbitY = e.clientY;
      } else orbitPointer = null;
      return;
    }
    tapPointer = e.pointerId; tapX = e.clientX; tapY = e.clientY;
    if (camMode === CAM_ORBIT) {
      e.preventDefault();
      orbitPointer = e.pointerId; orbitX = e.clientX; orbitY = e.clientY;
    }
  }, { passive: false });

  window.addEventListener('pointermove', (e) => {
    if (tapPointer === e.pointerId && Math.hypot(e.clientX - tapX, e.clientY - tapY) > MOVE_PX) {
      tapPointer = null; // this is a drag, not a tap
    }
    if (orbitPointer !== e.pointerId) return;
    const dx = e.clientX - orbitX, dy = e.clientY - orbitY;
    orbitX = e.clientX; orbitY = e.clientY;
    const gain=sensitivityGain(controlSensitivity.camera);
    orbitYaw -= dx * 0.0075*gain;
    orbitElev = clamp(orbitElev + dy * 0.005*gain, ORBIT_ELEV_MIN, ORBIT_ELEV_MAX);
    e.preventDefault();
  }, { passive: false });

  window.addEventListener('pointerup', (e) => {
    if (tapPointer === e.pointerId) {
      lastTapAt = performance.now(); lastTapX = e.clientX; lastTapY = e.clientY;
      tapPointer = null;
    }
    if (orbitPointer === e.pointerId) orbitPointer = null;
  });
  window.addEventListener('pointercancel', (e) => {
    if (tapPointer === e.pointerId) tapPointer = null;
    if (orbitPointer === e.pointerId) orbitPointer = null;
    lastTapAt = -1;
  });
}

// ---------------------------------------------------------------------------
// UI bindings
// ---------------------------------------------------------------------------
function bindRudderButton(btn: HTMLElement, side: 'left' | 'right'): () => void {
  return bindHeldButton(btn, () => appState === 'flying', held => {
    yawHeld[side] = held;
    if (held) audio.click();
  });
}

function bindUI(): void {
  const build=import.meta.env.VITE_BUILD_NUMBER||'DEV';
  $id('menuBuild').textContent='BUILD '+build+' · FOLD-READY';
  $id('hudBuild').textContent='BUILD '+build;
  const savedAtLaunch=readFlight();
  if(savedAtLaunch)selectedMission=savedAtLaunch.id;
  renderMissions();
  updateLaunchLabel();
  updateInputModeUI();
  updateOptionButtons();
  bindJoystick();
  bindPowerToggle();
  bindNacelleSlider();
  bindCameraGestures();
  $id('repairBtn').addEventListener('click',()=>{career=repairCareer(career);saveCareer();renderCareer();});

  $id('assistBtn').addEventListener('click',()=>{
    if(appState!=='flying')return;
    if(holdAltitude!==null){holdAltitude=null;$id('assistBtn').textContent='ASSIST OFF';return;}
    if(state.onGround||state.nacelleAngle<75){showToast('ASSIST AVAILABLE IN VTOL FLIGHT',1500);return;}
    holdAltitude=state.pos.y;$id('assistBtn').textContent='ASSIST ON';showToast('HOVER ALTITUDE ASSIST ACTIVE',1800);
  });
  document.querySelectorAll<HTMLButtonElement>('#pauseQuality button').forEach(b=>b.addEventListener('click',()=>{
    quality=b.dataset.quality as Quality;applyQuality();saveOptions();updateOptionButtons();
  }));
  applyQuality();

  // Preflight steering toggle (does not request permission until launch).
  steerSelect.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
    if (!btn || appState !== 'menu') return;
    audio.init(); audio.click();
    void setInputMode(btn.dataset.mode as InputMode, false);
  });

  async function launch(newRequested:boolean):Promise<void>{
    if(launching||appState!=='menu')return;
    const saved=readFlight();
    const action=launchAction(!!saved, newRequested);
    if(action==='new'&&!canFly(selectedMission,career))return;
    if(action==='new'&&saved&&!window.confirm('Start a new flight and replace your saved flight?'))return;
    launching=true;
    launchBtn.disabled=true;
    const newBtn=$id<HTMLButtonElement>('newFlightBtn');newBtn.disabled=true;
    const oldLabel=launchLabel.textContent;
    launchLabel.textContent='STARTING…';
    audio.init();audio.click();
    let fallback=false;
    if(inputMode==='tilt'){
      const ok=await enableTilt();
      if(!ok){fallback=true;inputMode='touch';tilt.disable();saveOptions();updateInputModeUI();}
    }
    launching=false;launchBtn.disabled=false;newBtn.disabled=false;
    launchLabel.textContent=oldLabel;
    camSnap=true;
    if(action==='continue')restoreFlight();else startMission(selectedMission);
    if(fallback)showToast('MOTION ACCESS UNAVAILABLE — TOUCH STICK ACTIVE',3200);
    else if(action==='new'&&inputMode==='tilt')showToast('HOLD PHONE NATURALLY AND TILT TO STEER',2400);
  }
  launchBtn.addEventListener('click',()=>{void launch(false);});
  $id('newFlightBtn').addEventListener('click',()=>{void launch(true);});

  // In-flight buttons
  $id('pauseBtn').addEventListener('click', () => openPause());
  $id('soundBtn').addEventListener('click', () => {
    audio.init();
    audio.setMuted(!audio.muted);
    $id('soundBtn').textContent = audio.muted ? 'MUTE' : 'SND';
    audio.click();
  });
  $id('gearBtn').addEventListener('click', () => {
    if (appState !== 'flying') return;
    controls.gearDown = !controls.gearDown;
    audio.click();
    showToast(controls.gearDown ? 'LANDING GEAR DOWN' : 'LANDING GEAR UP', 1300);
    updateHudSlow();
  });
  $id('camBtn').addEventListener('click', () => cycleCamera());
  $id('pauseZero').addEventListener('click', () => {
    zeroTilt();
    audio.click();
    pendingResumeToast = 'TILT NEUTRAL SAVED — HOLD PHONE NATURALLY';
    const btn = $id('pauseZero');
    btn.textContent = 'CALIBRATED — ZERO SET';
    window.setTimeout(() => { btn.textContent = 'ZERO TILT — SET NEUTRAL'; }, 1400);
  });

  document.querySelectorAll<HTMLButtonElement>('.preset').forEach(btn => {
    btn.addEventListener('click', () => {
      if (appState !== 'flying') return;
      const val = Number(btn.dataset.nacelle);
      controls.nacelleTarget = val;
      updateModeButtons();
      audio.click();
      const names: Record<number, string> = { 0: 'FWD 0° — FORWARD FLIGHT', 45: 'CONV 45° — CONVERSION', 90: 'VTOL 90° — HOVER' };
      showToast(names[val] ?? `${val}°`, 1500);
    });
  });

  resetYawLeft = bindRudderButton($id('yawLeft'), 'left');
  resetYawRight = bindRudderButton($id('yawRight'), 'right');

  // Pause modal
  $id('resumeBtn').addEventListener('click', () => resumeFlight());
  $id('restartBtn').addEventListener('click', () => { if(!window.confirm('Restart this flight and replace your saved progress?'))return; audio.click(); startMission(currentMission); });
  $id('abortBtn').addEventListener('click', () => { audio.click(); returnToMenu(); });
  pauseOverlay.querySelectorAll<HTMLButtonElement>('#pauseSteer button').forEach(btn => {
    btn.addEventListener('click', async () => {
      audio.init(); audio.click();
      const ok = await setInputMode(btn.dataset.mode as InputMode, true);
      if (!ok) pendingResumeToast = 'MOTION ACCESS UNAVAILABLE — TOUCH STICK ACTIVE';
      updateInputModeUI();
    });
  });
  pauseOverlay.querySelectorAll<HTMLInputElement>('[data-sensitivity]').forEach(input=>{
    input.addEventListener('input',()=>{
      const key=input.dataset.sensitivity!;
      const value=normalizeSensitivity(Number(input.value));
      if(key==='tilt')tilt.sensitivity=value;
      else if(key==='nacelle')nacelleSensitivity=value;
      else controlSensitivity[key as ExtraSensitivity]=value;
      updateOptionButtons();
      saveOptions();
    });
  });

  // Result modal
  $id('resultRetry').addEventListener('click', () => { audio.click(); clearFlight();startMission(currentMission); });
  $id('resultMissions').addEventListener('click', () => { audio.click(); returnToMenu(); });

  // Click-away on pause overlay? Keep explicit buttons.
}

function cycleCamera(): void {
  if (appState !== 'flying') return;
  camMode = (camMode + 1) % CAM_NAMES.length;
  camLabel.textContent = CAM_NAMES[camMode];
  camSnap = true;
  audio.click();
  if (camMode === CAM_ORBIT) showToast('CAMERA — ORBIT · DRAG TO LOOK · DOUBLE-TAP TO RE-CENTER', 2400);
  else showToast(`CAMERA — ${CAM_NAMES[camMode]}`, 1400);
}

function openPause(): void {
  if (appState !== 'flying') return;
  appState = 'paused';
  saveFlight();
  releaseHeldControls();
  audio.setActive(false);
  audio.click();
  updateInputModeUI();
  pauseOverlay.classList.remove('hidden');
  hideTiltHint();
}
function resumeFlight(): void {
  if (appState !== 'paused') return;
  pauseOverlay.classList.add('hidden');
  appState = 'flying';
  lastFrame = performance.now();
  accumulator = 0;
  noSignalSince = performance.now();
  tiltHintDismissed = false;
  tiltLiveAnnounced = inputMode === 'tilt' ? (tilt.enabled && tilt.hasSignal) : false;
  audio.setActive(true);
  audio.click();
  if (pendingResumeToast) { showToast(pendingResumeToast, 2800); pendingResumeToast = ''; }
}

function bindKeyboard(): void {
  window.addEventListener('keydown', (e) => {
    if(e.target instanceof HTMLInputElement && e.target.type==='range')return;
    const code = e.code;
    const gameKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyZ', 'KeyX', 'KeyG', 'KeyC', 'KeyP', 'KeyT', 'KeyM', 'Enter'];
    if (gameKeys.includes(code)) e.preventDefault();
    if (appState === 'menu') {
      if ((code === 'Enter' || code === 'Space') && !launching) { launchBtn.click(); }
      return;
    }
    if (code === 'Escape' || code === 'KeyP') {
      if (appState === 'flying') openPause();
      else if (appState === 'paused') resumeFlight();
      return;
    }
    if (appState === 'paused' && code === 'Enter') { resumeFlight(); return; }
    if (code === 'KeyM') { $id('soundBtn').click(); return; }
    if (appState !== 'flying') return;
    keys.add(code);
    if (e.repeat) return;
    if (code === 'KeyG') $id('gearBtn').click();
    if (code === 'KeyC') cycleCamera();
    if (code === 'KeyT') { zeroTilt(); audio.click(); showToast('TILT RE-CENTERED · NEUTRAL SAVED', 1400); }
    if (code === 'Digit1') { controls.nacelleTarget = 0; updateModeButtons(); audio.click(); showToast('FWD 0° — FORWARD FLIGHT', 1400); }
    if (code === 'Digit2') { controls.nacelleTarget = 45; updateModeButtons(); audio.click(); showToast('CONV 45° — CONVERSION', 1400); }
    if (code === 'Digit3') { controls.nacelleTarget = 90; updateModeButtons(); audio.click(); showToast('VTOL 90° — HOVER', 1400); }
    if (code === 'KeyZ') { controls.nacelleTarget = 90; updateModeButtons(); }
    if (code === 'KeyX') { controls.nacelleTarget = 0; updateModeButtons(); }
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); });
  window.addEventListener('blur', () => {
    releaseHeldControls();
    if (joyPointer !== null) { joyPointer = null; touchRoll = 0; touchPitch = 0; resetJoystickVisual(); }
  });
}

// ---------------------------------------------------------------------------
// Layout / resize
// ---------------------------------------------------------------------------
function resize(): void {
  const w = Math.max(280, window.innerWidth);
  const h = Math.max(280, window.innerHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, quality==='low'?.8:quality==='high'?2:1.25);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  hudCanvas.width = Math.round(w * dpr);
  hudCanvas.height = Math.round(h * dpr);
  updateMenuFoot();
  void rotateNote;
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
function frame(now: number): void {
  requestAnimationFrame(frame);
  const frameMs=now-lastFrame;
  const rawDt=simFrameSeconds(frameMs);
  if(frameMs>0)fps+=((1000/frameMs)-fps)*.07;
  lastFrame = now;
  elapsed += rawDt;

  if (appState === 'menu') {
    osprey.group.position.copy(showcasePos);
    osprey.group.quaternion.copy(showcaseQuat);
    osprey.update(rawDt, {
      nacelleAngle: 90, gearPos: 1, gearDown: true, spin: 0, rotorPower: 0.72,
      cockpit: false, rollInput: 0, pitchInput: 0, yawInput: 0, elapsed, airborne: false,
    });
    updateMenuCamera(rawDt);
    world.update(rawDt, elapsed, camera, showcasePos);
    padBeacon.visible = false;
    renderer.render(scene, camera);
    return;
  }

  if (appState === 'paused') {
    renderer.render(scene, camera);
    return;
  }

  // flying, complete, crashed
  updateSteering(rawDt);
  if (appState === 'flying') {
    accumulator += rawDt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < 24 && appState === 'flying') {
      simulateStep(FIXED_DT);
      accumulator -= FIXED_DT;
      steps++;
    }
    if (steps >= 24) accumulator = Math.min(accumulator,FIXED_DT);
  }

  osprey.group.position.copy(state.pos);
  osprey.group.quaternion.copy(state.quat);
  osprey.update(rawDt, poseFromState());
  updateCamera(rawDt);
  world.update(rawDt, elapsed, camera, state.pos,state.flightTime);
  updateLandingBeacon(elapsed);
  renderer.render(scene, camera);

  hudSlowTimer += rawDt;
  if (hudSlowTimer >= 0.055) { hudSlowTimer = 0; updateHudSlow(); }
  updateHudFast();
  drawCompass();
  drawFlightHud();
  updateTiltHint(now);
  audio.update(state.engine, state.tas, state.nacelleAngle > 55, appState === 'flying');
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => { window.setTimeout(resize, 120); window.setTimeout(resize, 450); });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', resize);
}
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => resize()).observe($id('app'));
}
window.addEventListener('pagehide', () => { saveFlight(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    lastFrame = performance.now();
    accumulator = 0;
  } else if (appState === 'flying') {
    // Auto-pause when the phone is locked or the app is hidden.
    openPause();
  }
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());
document.addEventListener('touchmove', (e) => {
  const t = e.target as HTMLElement | null;
  if (t && (t.closest('.menu') || t.closest('.modal') || t.closest('.deck') === null)) return;
  if (t && (t.closest('.deck') || t.closest('#hud'))) e.preventDefault();
}, { passive: false });

tilt.onSignalChange = (ok) => {
  if (ok && appState === 'flying' && inputMode === 'tilt') {
    noSignalSince = performance.now();
    if (!tiltHint.classList.contains('hidden')) hideTiltHint();
  }
};

bindUI();
bindKeyboard();
resize();
updateInputModeUI();
updateHudSlow();
requestAnimationFrame((t) => { lastFrame = t; frame(t); });

// Debug handle for the development preview and automated checks.
(window as unknown as { __osprey?: Record<string, unknown> }).__osprey = {
  get state() { return state; },
  get controls() { return controls; },
  get appState() { return appState; },
  get runtime() { return runtime; },
  get inputMode() { return inputMode; },
  get camMode() { return camMode; },
  get orbit() { return { yaw: orbitYaw, elev: orbitElev }; },
  get nacelleSensitivity() { return nacelleSensitivity; },
  get controlSensitivity() { return {...controlSensitivity}; },
  get powerDirection() { return powerDir; },
  get savedNeutral() { return savedNeutral; },
  tilt, audio,
  startMission, returnToMenu, openPause, resumeFlight, cycleCamera, recenterCamera, zeroTilt,
  setThrottle: (v: number) => { controls.throttle = clamp(v, 0, 1); },
  setNacelle: (v: number) => { controls.nacelleTarget = clamp(v, 0, 90); updateModeButtons(); },
  teleport: (x: number, y: number, z: number, headingDeg: number, speed: number, nacelle = 0) => {
    state.pos.set(x, y, z);
    state.quat.setFromEuler(new THREE.Euler(0, -rad(headingDeg), 0, 'YXZ'));
    state.vel.set(Math.sin(rad(headingDeg)), 0, -Math.cos(rad(headingDeg))).multiplyScalar(speed);
    state.vel.applyQuaternion(new THREE.Quaternion());
    state.omega.set(0, 0, 0);
    state.nacelleAngle = nacelle; state.nacelleTarget = nacelle;
    state.onGround = false; state.crashed = false;
    camSnap = true;
  },
  constants: { MASS, G, WING_AREA, RHO0, GEAR_HEIGHT },
};
void lastHudUpdate;
