import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './physics';
import { SITES, sitePosition, type SiteId } from './operations';

export const BASE_ELEV = 18.06;
export const PAD01_X = 0;
export const PAD01_Z = 0;
export const PAD01_RADIUS = 17;

// The renderer and collision query the very same triangular heightfield.
export const TERRAIN_SIZE = 15000;
export const TERRAIN_CENTER_Z = -1800;
export const TERRAIN_SEGMENTS = 200;
export const TERRAIN_STEP = TERRAIN_SIZE / TERRAIN_SEGMENTS;
const TERRAIN_MIN_X = -TERRAIN_SIZE / 2;
const TERRAIN_MIN_Z = TERRAIN_CENTER_Z - TERRAIN_SIZE / 2;
const terrainVertices = new Float32Array((TERRAIN_SEGMENTS + 1) ** 2);
terrainVertices.fill(NaN);

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}
function fbm(x: number, z: number, oct = 4): number {
  let amp = 0.5, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x, z);
    norm += amp;
    x = x * 2.03 + 17.1; z = z * 2.03 - 9.3; amp *= 0.5;
  }
  return sum / norm;
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function coastZ(x: number): number {
  return 900 + 180 * Math.sin(x * 0.0011 + 0.4) + 90 * Math.sin(x * 0.0027 - 0.7);
}

export function terrainHeight(x: number, z: number): number {
  const s = coastZ(x) - z; // metres inland from the shore (positive = land)
  const hCoast = 18 * (s / 970);
  const inlandF = smoothstep(1000, 3300, s);
  const n = fbm(x * 0.00052 + 11.3, z * 0.00052 - 4.1, 4);
  const n2 = fbm(x * 0.0017 - 2.0, z * 0.0017 + 7.4, 3);
  const hills = inlandF * (70 + Math.pow(n, 1.75) * 640);
  const local = smoothstep(700, 1600, s) * (n2 - 0.5) * 60;
  // Low ridge along the west side so the coast is framed nicely.
  const west = Math.pow(smoothstep(1700, 5200, -x), 1.2) * (0.35 + 0.65 * fbm(x * 0.0008 + 4, z * 0.0008 - 8, 3)) * 260;
  const hNat = hCoast + hills + local + west;
  const d = Math.hypot(x, z * 0.98);
  const flat = 1 - smoothstep(520, 900, d);
  let h = lerp(hNat, 18, flat);
  for (const site of Object.values(SITES)) {
    if (site.type !== 'land' && site.type !== 'island') continue;
    const d = Math.hypot(x-site.x,z-site.z);
    // Keep the four vertices of every triangle under the square pad below its deck.
    const flatRadius = Math.SQRT2 * (site.radius + 4 + TERRAIN_STEP);
    h=lerp(h,site.y-0.12,1-smoothstep(flatRadius,site.type==='island'?280:230,d));
  }
  return h;
}

function terrainVertexHeight(ix:number, iz:number):number {
  const index=iz*(TERRAIN_SEGMENTS+1)+ix;
  let h=terrainVertices[index];
  if(Number.isNaN(h)){
    h=Math.fround(terrainHeight(TERRAIN_MIN_X+ix*TERRAIN_STEP,TERRAIN_MIN_Z+iz*TERRAIN_STEP));
    terrainVertices[index]=h;
  }
  return h;
}

/** Same triangle split as THREE.PlaneGeometry; no raycasting in the hot path. */
export function terrainSurface(x:number,z:number):{height:number;slope:number}{
  const gx=(x-TERRAIN_MIN_X)/TERRAIN_STEP, gz=(z-TERRAIN_MIN_Z)/TERRAIN_STEP;
  if(gx<0||gz<0||gx>TERRAIN_SEGMENTS||gz>TERRAIN_SEGMENTS)return {height:-1,slope:0};
  const ix=Math.min(TERRAIN_SEGMENTS-1,Math.floor(gx)), iz=Math.min(TERRAIN_SEGMENTS-1,Math.floor(gz));
  const u=gx-ix,v=gz-iz;
  const a=terrainVertexHeight(ix,iz), b=terrainVertexHeight(ix,iz+1);
  const c=terrainVertexHeight(ix+1,iz+1), d=terrainVertexHeight(ix+1,iz);
  if(u+v<=1)return {height:a+(d-a)*u+(b-a)*v,slope:Math.hypot(d-a,b-a)/TERRAIN_STEP};
  return {height:c+(b-c)*(1-u)+(d-c)*(1-v),slope:Math.hypot(c-b,c-d)/TERRAIN_STEP};
}

export function terrainSlope(x: number, z: number): number {
  return terrainSurface(x,z).slope;
}

export interface GroundInfo {
  height: number;
  slope: number;
  onPad: boolean;
}

export function isHardSurface(x: number, z: number): boolean {
  // Apron
  if (x >= -114 && x <= 114 && z >= -107 && z <= 37) return true;
  // Runway (east-west strip)
  if (x >= -410 && x <= 410 && z >= 168 && z <= 198) return true;
  // Taxiway connecting apron to runway
  if (x >= 52 && x <= 76 && z >= 35 && z <= 170) return true;
  return false;
}

export function groundInfo(x: number, z: number, seconds=0): GroundInfo {
  for (const id of Object.keys(SITES) as SiteId[]) {
    if (id==='base') continue;
    const site=SITES[id], pos=sitePosition(id,seconds);
    if (Math.abs(x-pos.x)<=site.radius+4 && Math.abs(z-pos.z)<=site.radius+4)
      return {height:site.y,slope:0,onPad:true};
  }
  if (isHardSurface(x, z)) return { height: BASE_ELEV, slope: 0, onPad: true };
  return {...terrainSurface(x,z),onPad:false};
}

export function onPad01(x: number, z: number): boolean {
  return Math.hypot(x - PAD01_X, z - PAD01_Z) <= PAD01_RADIUS;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!];
}

function canvasTex(c: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = 4;
  return t;
}

function tarmacTexture(): THREE.CanvasTexture {
  const [c, g] = makeCanvas(256, 256);
  g.fillStyle = '#777b76'; g.fillRect(0, 0, 256, 256);
  const rng = mulberry32(44);
  for (let i = 0; i < 6000; i++) {
    const v = 90 + Math.floor(rng() * 70);
    g.fillStyle = `rgba(${v},${v + 2},${v},${0.10 + rng() * 0.15})`;
    g.fillRect(rng() * 256, rng() * 256, 1 + rng() * 2, 1 + rng() * 2);
  }
  for (let i = 0; i < 12; i++) {
    g.strokeStyle = `rgba(35,38,36,${0.10 + rng() * 0.12})`;
    g.lineWidth = 1;
    g.beginPath();
    let x = rng() * 256, y = rng() * 256;
    g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (rng() - 0.5) * 50; y += (rng() - 0.5) * 50; g.lineTo(x, y); }
    g.stroke();
  }
  // expansion joints
  g.strokeStyle = 'rgba(30,32,30,0.35)'; g.lineWidth = 2;
  g.strokeRect(0, 0, 256, 128); g.strokeRect(128, 0, 128, 128); g.strokeRect(0, 128, 256, 128); g.strokeRect(128, 128, 128, 128);
  return canvasTex(c, 8, 5);
}

function padTexture(label: string, subtitle: string): THREE.CanvasTexture {
  const [c, g] = makeCanvas(512, 512);
  g.fillStyle = '#343b3c'; g.fillRect(0, 0, 512, 512);
  const rng = mulberry32(7);
  for (let i = 0; i < 2600; i++) {
    const a = 0.05 + rng() * 0.08;
    g.fillStyle = rng() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a * 1.4})`;
    g.fillRect(rng() * 512, rng() * 512, 1 + rng() * 3, 1 + rng() * 3);
  }
  const cx = 256, cy = 256;
  g.strokeStyle = '#e8e4d2'; g.lineWidth = 13;
  g.beginPath(); g.arc(cx, cy, 226, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = '#ffc24b'; g.lineWidth = 7;
  g.setLineDash([28, 22]);
  g.beginPath(); g.arc(cx, cy, 196, 0, Math.PI * 2); g.stroke();
  g.setLineDash([]);
  // Large H
  g.fillStyle = '#ece8d6';
  g.fillRect(cx - 86, cy - 105, 34, 210);
  g.fillRect(cx + 52, cy - 105, 34, 210);
  g.fillRect(cx - 86, cy - 17, 172, 34);
  // corner chevrons
  g.strokeStyle = '#ffc24b'; g.lineWidth = 10;
  for (let k = 0; k < 4; k++) {
    const ang = k * Math.PI / 2 + Math.PI / 4;
    const x = cx + Math.cos(ang) * 166, y = cy + Math.sin(ang) * 166;
    g.save(); g.translate(x, y); g.rotate(ang + Math.PI / 4);
    g.beginPath(); g.moveTo(-14, -18); g.lineTo(12, 0); g.lineTo(-14, 18); g.stroke();
    g.restore();
  }
  g.fillStyle = '#ffc24b'; g.textAlign = 'center';
  g.font = '700 46px "Arial Narrow", Arial, sans-serif';
  g.fillText(label, cx, cy + 190);
  g.fillStyle = 'rgba(232,228,210,0.85)';
  g.font = '600 22px Arial, sans-serif';
  g.fillText(subtitle, cx, cy - 160);
  return canvasTex(c, 1, 1);
}

function runwayTexture(): THREE.CanvasTexture {
  const [c, g] = makeCanvas(2048, 256);
  g.fillStyle = '#3d4345'; g.fillRect(0, 0, 2048, 256);
  const rng = mulberry32(92);
  // asphalt wear strips
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(20,22,24,0.25)'); grad.addColorStop(0.22, 'rgba(0,0,0,0)');
  grad.addColorStop(0.5, 'rgba(20,20,18,0.28)'); grad.addColorStop(0.78, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(20,22,24,0.25)');
  g.fillStyle = grad; g.fillRect(0, 0, 2048, 256);
  for (let i = 0; i < 12000; i++) {
    const a = 0.04 + rng() * 0.09;
    g.fillStyle = rng() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    g.fillRect(rng() * 2048, rng() * 256, 1 + rng() * 4, 1 + rng() * 2);
  }
  // edge lines
  g.fillStyle = '#d9d7c8';
  g.fillRect(0, 14, 2048, 7); g.fillRect(0, 235, 2048, 7);
  // centerline dashes
  for (let x = 180; x < 1880; x += 94) g.fillRect(x, 123, 52, 9);
  // threshold piano keys
  for (const end of [0, 1]) {
    g.save();
    if (end === 1) { g.translate(2048, 0); g.scale(-1, 1); }
    for (let i = 0; i < 8; i++) {
      const y = 36 + i * 24;
      g.fillStyle = '#e4e2d4'; g.fillRect(46, y, 104, 12);
    }
    // runway designator
    g.fillStyle = '#e4e2d4';
    g.save(); g.translate(210, 128); g.rotate(Math.PI / 2);
    g.font = '900 100px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(end === 0 ? '09' : '27', 0, 0);
    g.restore();
    g.restore();
  }
  // touchdown aiming markers
  g.fillStyle = '#dedccb';
  for (const x of [480, 530, 1518, 1568]) { g.fillRect(x, 86, 36, 12); g.fillRect(x, 158, 36, 12); }
  return canvasTex(c, 1, 1);
}

function hangarDoorTexture(): THREE.CanvasTexture {
  const [c, g] = makeCanvas(512, 256);
  g.fillStyle = '#5d6660'; g.fillRect(0, 0, 512, 256);
  for (let x = 0; x < 512; x += 32) {
    g.fillStyle = 'rgba(0,0,0,0.22)'; g.fillRect(x, 0, 3, 256);
    g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(x + 3, 0, 6, 256);
  }
  for (let y = 0; y < 256; y += 64) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, y, 512, 3); }
  g.fillStyle = '#1f2422'; g.fillRect(0, 0, 512, 18);
  return canvasTex(c, 1, 1);
}

function windowStripTexture(cols: number): THREE.CanvasTexture {
  const [c, g] = makeCanvas(512, 64);
  g.fillStyle = '#505955'; g.fillRect(0, 0, 512, 64);
  const w = 512 / cols;
  for (let i = 0; i < cols; i++) {
    g.fillStyle = i % 3 === 1 ? '#233c43' : '#16282e';
    g.fillRect(i * w + 7, 12, w - 14, 40);
    g.fillStyle = 'rgba(160,200,210,0.16)';
    g.beginPath(); g.moveTo(i * w + 8, 52); g.lineTo(i * w + w * 0.55, 12); g.lineTo(i * w + w * 0.8, 12); g.lineTo(i * w + 8 + w * 0.35, 52); g.fill();
  }
  return canvasTex(c, 1, 1);
}

function softCloudTexture(seed: number): THREE.CanvasTexture {
  const [c, g] = makeCanvas(256, 128);
  const rng = mulberry32(seed);
  for (let i = 0; i < 28; i++) {
    const x = 45 + rng() * 166, y = 58 + (rng() - 0.5) * 44, r = 22 + rng() * 34;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,247,235,0.20)');
    gr.addColorStop(0.55, 'rgba(240,238,232,0.10)');
    gr.addColorStop(1, 'rgba(232,236,240,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function bladeDiscTexture(): THREE.CanvasTexture {
  const [c, g] = makeCanvas(256, 256);
  g.clearRect(0, 0, 256, 256);
  const cx = 128, cy = 128;
  // soft disc
  const gr = g.createRadialGradient(cx, cy, 8, cx, cy, 126);
  gr.addColorStop(0, 'rgba(190,200,196,0.05)');
  gr.addColorStop(0.25, 'rgba(200,208,204,0.13)');
  gr.addColorStop(0.86, 'rgba(210,216,212,0.20)');
  gr.addColorStop(0.97, 'rgba(255,205,100,0.34)');
  gr.addColorStop(1, 'rgba(255,205,100,0)');
  g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, 126, 0, Math.PI * 2); g.fill();
  // blurred blade wedges
  g.save(); g.translate(cx, cy);
  for (let k = 0; k < 3; k++) {
    g.save(); g.rotate(k * Math.PI * 2 / 3);
    const bg = g.createLinearGradient(0, 0, 0, -120);
    bg.addColorStop(0.15, 'rgba(25,30,32,0.0)');
    bg.addColorStop(0.35, 'rgba(25,30,32,0.22)');
    bg.addColorStop(0.9, 'rgba(25,30,32,0.30)');
    bg.addColorStop(1, 'rgba(25,30,32,0.0)');
    g.fillStyle = bg;
    g.beginPath();
    g.moveTo(6, -16); g.quadraticCurveTo(20, -70, 12, -120); g.lineTo(-10, -120); g.quadraticCurveTo(-10, -70, -6, -16);
    g.closePath(); g.fill();
    g.restore();
  }
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface World {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  sky: THREE.Mesh;
  ocean: THREE.Mesh;
  clouds: THREE.Group;
  windsock: THREE.Group;
  sunDir: THREE.Vector3;
  focus: THREE.Vector3;
  setNight(night:boolean):void;
  update(dt: number, elapsed: number, camera: THREE.Camera, focusPos: THREE.Vector3, flightSeconds?:number): void;
}

export function createWorld(scene: THREE.Scene): World {
  scene.fog = new THREE.FogExp2(0xb8c8d2, 0.000105);
  scene.background = new THREE.Color(0xb8c8d2);

  // Warm late-afternoon sun in the south-west.
  const sunDir = new THREE.Vector3(-0.62, 0.43, 0.58).normalize();

  const hemi = new THREE.HemisphereLight(0xb9d4ef, 0x5e604b, 1.25);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffe2b8, 3.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 260;
  sun.shadow.camera.left = -55; sun.shadow.camera.right = 55;
  sun.shadow.camera.top = 55; sun.shadow.camera.bottom = -55;
  sun.shadow.bias = -0.0012;
  sun.shadow.normalBias = 0.08;
  scene.add(sun);
  scene.add(sun.target);
  const fill = new THREE.DirectionalLight(0x9bbbd8, 0.45);
  fill.position.set(0.5, 0.4, -0.7);
  scene.add(fill);

  // ---------- Sky dome ----------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir },
      uHorizon: { value: new THREE.Color(0xd9d6c8) },
      uMid: { value: new THREE.Color(0x7fa8cf) },
      uZenith: { value: new THREE.Color(0x25528c) },
      uSunCol: { value: new THREE.Color(0xffd49a) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir; uniform vec3 uHorizon; uniform vec3 uMid; uniform vec3 uZenith; uniform vec3 uSunCol;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, -0.08, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
        col = mix(col, uZenith, smoothstep(0.16, 0.8, h));
        float sd = max(dot(d, normalize(uSunDir)), 0.0);
        col += uSunCol * (pow(sd, 900.0) * 14.0 + pow(sd, 48.0) * 0.38 + pow(sd, 5.0) * 0.12);
        // Soft warm haze band near the horizon
        float haze = exp(-abs(d.y) * 16.0);
        col = mix(col, uSunCol * 0.92, haze * 0.28 * (0.35 + 0.65 * pow(sd, 2.0)));
        if (d.y < 0.0) col = mix(col, uHorizon * 0.72, smoothstep(0.0, -0.07, d.y));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(16000, 32, 18), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);

  // ---------- Ocean ----------
  const oceanMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir },
      uFogCol: { value: new THREE.Color(0xc7cdd0) },
      uDeep: { value: new THREE.Color(0x0b3544) },
      uShallow: { value: new THREE.Color(0x1b6a75) },
      uSky: { value: new THREE.Color(0x88abc8) },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime; uniform vec3 uSunDir; uniform vec3 uFogCol; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uSky;
      varying vec3 vWorld;
      void main() {
        vec2 p = vWorld.xz;
        float t = uTime;
        // Analytic wave normal from a few travelling swells.
        float s1 = cos(p.x * 0.085 + p.y * 0.031 + t * 0.9) * 0.055;
        float s2 = cos(p.x * -0.041 + p.y * 0.11 + t * 1.35) * 0.045;
        float s3 = cos(p.x * 0.24 + p.y * 0.19 + t * 2.2) * 0.022;
        float s4 = cos(p.x * -0.31 + p.y * 0.12 + t * 1.7) * 0.018;
        vec3 n = normalize(vec3(s1 + s2 * 0.5 + s3 + s4, 1.0, s2 * 0.8 - s1 * 0.4 + s4 - s3 * 0.6));
        vec3 V = normalize(cameraPosition - vWorld);
        float ndv = max(dot(n, V), 0.0);
        float fres = 0.025 + 0.975 * pow(1.0 - ndv, 5.0);
        vec3 base = mix(uDeep, uShallow, 0.42 + 0.25 * sin(p.x * 0.011 + p.y * 0.007));
        vec3 col = mix(base, uSky, clamp(fres * 0.85, 0.0, 0.82));
        vec3 H = normalize(V + normalize(uSunDir));
        float spec = pow(max(dot(n, H), 0.0), 170.0);
        col += vec3(1.0, 0.72, 0.42) * spec * 3.4;
        float glitter = pow(max(dot(n, H), 0.0), 900.0);
        col += vec3(1.0, 0.86, 0.65) * glitter * 5.0;
        float dist = length(cameraPosition - vWorld);
        float fog = 1.0 - exp(-dist * 0.000095);
        col = mix(col, uFogCol, clamp(fog, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(52000, 52000, 1, 1), oceanMat);
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = 0.0;
  ocean.frustumCulled = false;
  scene.add(ocean);

  // ---------- Terrain ----------
  const terrainSizeX = TERRAIN_SIZE, terrainSizeZ = TERRAIN_SIZE;
  const terrainCenterZ = TERRAIN_CENTER_Z;
  const seg = TERRAIN_SEGMENTS;
  const terrainGeo = new THREE.PlaneGeometry(terrainSizeX, terrainSizeZ, seg, seg);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const cSand = new THREE.Color(0xc7ba93);
  const cWet = new THREE.Color(0x8f8567);
  const cGrass = new THREE.Color(0x66724d);
  const cScrub = new THREE.Color(0x7c7d52);
  const cDry = new THREE.Color(0x998c62);
  const cForest = new THREE.Color(0x3d4c36);
  const cRock = new THREE.Color(0x837b6c);
  const tmpC = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i) + terrainCenterZ;
    const h = terrainVertexHeight(i%(seg+1),Math.floor(i/(seg+1)));
    pos.setZ(i, z);
    pos.setY(i, h);
    // colours
    const n = fbm(x * 0.006 + 3.1, z * 0.006 - 1.7, 3);
    const nBig = fbm(x * 0.0018 - 8.2, z * 0.0018 + 2.4, 3);
    if (h < 1.2) tmpC.copy(cWet).lerp(cSand, clamp((h + 1.5) / 2.7, 0, 1));
    else if (h < 10) tmpC.copy(cSand).lerp(cGrass, smoothstep(5, 10, h) * 0.45);
    else {
      tmpC.copy(cGrass).lerp(cScrub, smoothstep(0.32, 0.7, n));
      tmpC.lerp(cDry, smoothstep(0.55, 0.9, nBig) * 0.45);
      tmpC.lerp(cForest, smoothstep(25, 150, h) * 0.55 * smoothstep(0.3, 0.75, n));
      tmpC.lerp(cRock, smoothstep(140, 420, h) * (0.55 + 0.35 * nBig));
    }
    if (h > 8 && isHardSurface(x, z)) tmpC.copy(cSand).lerp(cGrass, 0.5);
    const shade = 0.88 + n * 0.22;
    colors[i * 3] = tmpC.r * shade; colors[i * 3 + 1] = tmpC.g * shade; colors[i * 3 + 2] = tmpC.b * shade;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.receiveShadow = true;
  terrain.frustumCulled = false;
  scene.add(terrain);

  // ---------- Air base ----------
  const base = new THREE.Group();
  scene.add(base);

  const apronMat = new THREE.MeshStandardMaterial({ map: tarmacTexture(), roughness: 0.92, metalness: 0.02, color: 0xb8b8b0 });
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(228, 144), apronMat);
  apron.rotation.x = -Math.PI / 2;
  apron.position.set(0, BASE_ELEV, -35);
  apron.receiveShadow = true;
  base.add(apron);

  const padMat1 = new THREE.MeshStandardMaterial({ map: padTexture('PAD 01', 'V-22  ·  VTOL'), roughness: 0.82, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2 });
  const pad1 = new THREE.Mesh(new THREE.CircleGeometry(PAD01_RADIUS, 64), padMat1);
  pad1.rotation.x = -Math.PI / 2;
  pad1.position.set(PAD01_X, BASE_ELEV + 0.02, PAD01_Z);
  pad1.receiveShadow = true;
  base.add(pad1);

  const padMat2 = new THREE.MeshStandardMaterial({ map: padTexture('PAD 02', 'TILTROTOR'), roughness: 0.82, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: -2 });
  const pad2 = new THREE.Mesh(new THREE.CircleGeometry(14, 48), padMat2);
  pad2.rotation.x = -Math.PI / 2;
  pad2.position.set(82, BASE_ELEV + 0.02, -78);
  base.add(pad2);

  // Apron taxi markings
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xe0b94e });
  for (let i = 0; i < 5; i++) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(14, 0.45), lineMat);
    dash.rotation.x = -Math.PI / 2;
    dash.position.set(22, BASE_ELEV + 0.035, 28 - i * 27);
    base.add(dash);
  }
  const stopLine = new THREE.Mesh(new THREE.PlaneGeometry(18, 0.5), lineMat);
  stopLine.rotation.x = -Math.PI / 2; stopLine.position.set(64, BASE_ELEV + 0.035, 36);
  base.add(stopLine);

  // Runway
  const runwayMat = new THREE.MeshStandardMaterial({ map: runwayTexture(), roughness: 0.9, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: -2 });
  const runway = new THREE.Mesh(new THREE.PlaneGeometry(820, 32), runwayMat);
  runway.rotation.x = -Math.PI / 2;
  runway.position.set(0, BASE_ELEV + 0.02, 183);
  runway.receiveShadow = true;
  base.add(runway);

  // Taxiway
  const taxiMat = new THREE.MeshStandardMaterial({ color: 0x686d6a, roughness: 0.93 });
  const taxi = new THREE.Mesh(new THREE.PlaneGeometry(24, 134), taxiMat);
  taxi.rotation.x = -Math.PI / 2;
  taxi.position.set(64, BASE_ELEV + 0.012, 103);
  base.add(taxi);
  for (let i = 0; i < 8; i++) {
    const d = new THREE.Mesh(new THREE.PlaneGeometry(0.45, 8), lineMat);
    d.rotation.x = -Math.PI / 2;
    d.position.set(64, BASE_ELEV + 0.03, 44 + i * 16);
    base.add(d);
  }

  const buildingMat = new THREE.MeshStandardMaterial({ color: 0x8a8f84, roughness: 0.82, metalness: 0.08 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x5c6763, roughness: 0.6, metalness: 0.35 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x22282a, roughness: 0.5, metalness: 0.3 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x14262c, roughness: 0.12, metalness: 0.65 });
  const doorMat = new THREE.MeshStandardMaterial({ map: hangarDoorTexture(), roughness: 0.75, metalness: 0.25 });

  // Three arched hangars along the north side of the apron.
  for (let i = 0; i < 3; i++) {
    const hx = -62 + i * 62;
    const hz = -112;
    const hg = new THREE.Group();
    hg.position.set(hx, BASE_ELEV, hz);
    const walls = new THREE.Mesh(new THREE.BoxGeometry(44, 6.2, 22), buildingMat);
    walls.position.y = 3.1; walls.castShadow = true; walls.receiveShadow = true; hg.add(walls);
    const roof = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 44, 20, 1, false, 0, Math.PI), roofMat);
    roof.rotation.z = Math.PI / 2; roof.position.y = 6.2; roof.castShadow = true; hg.add(roof);
    // end walls under arch
    for (const sx of [-21.95, 21.95]) {
      const end = new THREE.Mesh(new THREE.BoxGeometry(0.4, 6.2, 22), buildingMat);
      end.position.set(sx, 3.1, 0); hg.add(end);
    }
    const door = new THREE.Mesh(new THREE.PlaneGeometry(25, 5.7), doorMat);
    door.position.set(0, 2.85, 11.03); hg.add(door);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(27, 0.4, 0.3), darkMat);
    trim.position.set(0, 5.95, 11.1); hg.add(trim);
    // hangar number board
    const [nc, ng] = makeCanvas(256, 64);
    ng.fillStyle = '#1d2523'; ng.fillRect(0, 0, 256, 64);
    ng.fillStyle = '#f2ead4'; ng.font = '700 40px "Arial Narrow", Arial, sans-serif'; ng.textAlign = 'center'; ng.textBaseline = 'middle';
    ng.fillText(`HANGAR 0${i + 1}`, 128, 34);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.2), new THREE.MeshBasicMaterial({ map: canvasTex(nc) }));
    sign.position.set(0, 6.9, 11.13); hg.add(sign);
    base.add(hg);
  }

  // Operations building
  {
    const b = new THREE.Group(); b.position.set(68, BASE_ELEV, -88);
    const body = new THREE.Mesh(new THREE.BoxGeometry(30, 8.5, 15), new THREE.MeshStandardMaterial({ color: 0xa59e88, roughness: 0.9 }));
    body.position.y = 4.25; body.castShadow = true; b.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(31, 0.5, 16), darkMat); roof.position.y = 8.6; b.add(roof);
    const winMat = new THREE.MeshBasicMaterial({ map: windowStripTexture(9), toneMapped: true });
    for (const z of [7.52, -7.52]) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(27, 2.1), winMat); win.position.set(0, 5.4, z); if (z < 0) win.rotation.y = Math.PI; b.add(win);
    }
    for (const x of [-15.02, 15.02]) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.1), winMat.clone()); win.rotation.y = x > 0 ? Math.PI / 2 : -Math.PI / 2; win.position.set(x, 5.4, 0); b.add(win);
    }
    base.add(b);
  }

  // Control tower
  {
    const t = new THREE.Group(); t.position.set(-84, BASE_ELEV, -72);
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(5.5, 13, 5.5), buildingMat); shaft.position.y = 6.5; shaft.castShadow = true; t.add(shaft);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(9, 4.2, 9), glassMat); cab.position.y = 15.1; cab.castShadow = true; t.add(cab);
    const cabTrim = new THREE.Mesh(new THREE.BoxGeometry(9.7, 0.5, 9.7), darkMat); cabTrim.position.y = 13.2; t.add(cabTrim);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(10.4, 0.7, 10.4), roofMat); roof.position.y = 17.5; t.add(roof);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 7, 8), darkMat); mast.position.y = 21.3; t.add(mast);
    base.add(t);
  }

  // Fuel tanks
  for (let i = 0; i < 2; i++) {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 5.2, 18), new THREE.MeshStandardMaterial({ color: 0xd7d6cc, roughness: 0.45, metalness: 0.2 }));
    tank.position.set(95 + i * 6.4, BASE_ELEV + 2.6, -57); tank.castShadow = true; base.add(tank);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(2.43, 2.43, 0.8, 18), new THREE.MeshStandardMaterial({ color: 0xb44732, roughness: 0.6 }));
    band.position.set(95 + i * 6.4, BASE_ELEV + 3.8, -57); base.add(band);
  }

  // Floodlight poles
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x6f7672, roughness: 0.6, metalness: 0.5 });
  for (const [px, pz] of [[-104, -14], [-104, 22], [104, -14], [104, 22], [22, -100], [22, 30]] as const) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 13, 8), poleMat);
    pole.position.set(px, BASE_ELEV + 6.5, pz); pole.castShadow = true; base.add(pole);
    const head = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.55, 1.2), darkMat);
    head.position.set(px + (px > 0 ? -1 : 1), BASE_ELEV + 13.1, pz); base.add(head);
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.6), new THREE.MeshBasicMaterial({ color: 0xfff0c4 }));
    lens.position.set(px + (px > 0 ? -1 : 1), BASE_ELEV + 12.8, pz); lens.rotation.x = Math.PI / 2; base.add(lens);
  }

  // A small fuel truck and tow tractor for scale.
  {
    const truck = new THREE.Group(); truck.position.set(-24, BASE_ELEV, -79);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.2, 2.6), new THREE.MeshStandardMaterial({ color: 0x4f5d51, roughness: 0.6, metalness: 0.25 })); cab.position.set(0, 1.75, -2.8); truck.add(cab);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 5.0, 16), new THREE.MeshStandardMaterial({ color: 0xc0b9a2, roughness: 0.55, metalness: 0.2 })); tank.rotation.x = Math.PI / 2; tank.position.set(0, 2.05, 0.8); truck.add(tank);
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.45, 8.6), darkMat); chassis.position.set(0, 0.85, 0); truck.add(chassis);
    for (const z of [-2.9, 1.4, 2.8]) for (const x of [-1.15, 1.15]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.35, 12), darkMat); w.rotation.z = Math.PI / 2; w.position.set(x, 0.5, z); truck.add(w);
    }
    truck.castShadow = true; base.add(truck);
  }

  // Windsock near the pad
  const windsock = new THREE.Group();
  windsock.position.set(-25, BASE_ELEV, -11);
  const wsPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 7.5, 8), poleMat); wsPole.position.y = 3.75; wsPole.castShadow = true; windsock.add(wsPole);
  const sockPivot = new THREE.Group(); sockPivot.position.y = 7.35; windsock.add(sockPivot);
  const stripeMats = [new THREE.MeshStandardMaterial({ color: 0xe8e2cf, roughness: 0.8, side: THREE.DoubleSide }), new THREE.MeshStandardMaterial({ color: 0xe2672f, roughness: 0.8, side: THREE.DoubleSide })];
  for (let i = 0; i < 5; i++) {
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.34 - i * 0.045, 0.38 - i * 0.045, 0.55, 10, 1, true), stripeMats[i % 2]);
    seg.rotation.z = Math.PI / 2; seg.position.x = 0.28 + i * 0.55; sockPivot.add(seg);
  }
  base.add(windsock);

  // Windsock orientation points downwind. Wind comes from 250°.
  sockPivot.rotation.y = -Math.PI / 2 - (70 * Math.PI) / 180 + Math.PI / 2 + 0.5;
  sockPivot.rotation.z = -0.22;

  // Runway edge lights (instanced, cheap).
  const lightGeo = new THREE.BoxGeometry(0.35, 0.22, 0.35);
  const lightMat = new THREE.MeshBasicMaterial({ color: 0xfff3ce });
  const edgeCount = 2 * 21;
  const lights = new THREE.InstancedMesh(lightGeo, lightMat, edgeCount);
  const dummy = new THREE.Object3D();
  let li = 0;
  for (const side of [-1, 1]) for (let k = 0; k < 21; k++) {
    dummy.position.set(-400 + k * 40, BASE_ELEV + 0.15, 183 + side * 16.8);
    dummy.updateMatrix(); lights.setMatrixAt(li++, dummy.matrix);
  }
  base.add(lights);

  // Visible, landable operational locations. The deck and collision share the same coordinates.
  const siteGroups = new Map<SiteId, THREE.Group>();
  const deckMat = new THREE.MeshStandardMaterial({color:0x666e70,roughness:.9});
  const crateMat = new THREE.MeshStandardMaterial({color:0xa78750,roughness:.9});
  const steelMat = new THREE.MeshStandardMaterial({color:0x4d6670,roughness:.75});
  const lightsMat = new THREE.MeshBasicMaterial({color:0xffdf88,toneMapped:false});
  const painted = new THREE.MeshBasicMaterial({color:0xeacb65});
  const box=(g:THREE.Group,w:number,h:number,d:number,x:number,y:number,z:number,m:THREE.Material)=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);
    mesh.position.set(x,y,z);mesh.castShadow=true;mesh.receiveShadow=true;g.add(mesh);return mesh;
  };
  for (const id of Object.keys(SITES) as SiteId[]) {
    if(id==='base') continue;
    const site=SITES[id], r=site.radius+4;
    const g=new THREE.Group();siteGroups.set(id,g);scene.add(g);g.position.set(site.x,site.y,site.z);
    box(g,r*2,.6,r*2,0,-.3,0,deckMat);
    const marker=new THREE.Mesh(new THREE.CircleGeometry(site.radius,48),new THREE.MeshStandardMaterial({map:padTexture(site.label.split(' ')[0], 'LANDING ZONE'),roughness:.88,polygonOffset:true,polygonOffsetFactor:-2}));
    marker.rotation.x=-Math.PI/2;marker.position.y=.025;g.add(marker);
    for(const x of [-r+1,r-1])for(const z of [-r+1,r-1]) box(g,.7,.4,.7,x,.25,z,lightsMat);
    if(site.type==='ocean'){
      for(const x of [-r+3,r-3])for(const z of [-r+3,r-3])box(g,2.2,site.y+2,2.2,x,-site.y/2-1,z,steelMat);
      box(g,10,5,18,r+7,-2,0,steelMat);
      box(g,3,16,3,r+8,5,7,painted);
    }else if(site.type==='ship'){
      box(g,2*r+5,9,2*r+38,0,-4,-13,steelMat);
      box(g,18,8,12,0,4,-r-12,deckMat);
      box(g,14,3,4,0,9,-r-14,painted);
    }else{
      box(g,16,5,13,r+12,2.4,-6,id==='clinic'?painted:steelMat);
      box(g,18,.6,15,r+12,5.2,-6,deckMat);
      for(let i=0;i<3;i++) box(g,2,1.6,2,r+5,.8,7+i*3,crateMat);
    }
  }

  // ---------- Trees (instanced) ----------
  const rng = mulberry32(1337);
  const treeCount = 420;
  const trunkGeo = new THREE.CylinderGeometry(0.5, 0.8, 4.5, 5); trunkGeo.translate(0, 2.25, 0);
  const crownGeo = new THREE.ConeGeometry(3.2, 9.5, 7); crownGeo.translate(0, 8.6, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4d3d2c, roughness: 1 });
  const crownMat = new THREE.MeshStandardMaterial({ color: 0x2f4533, roughness: 0.95 });
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCount);
  let placed = 0, tries = 0;
  while (placed < treeCount && tries < 5000) {
    tries++;
    const x = (rng() - 0.5) * 9000 - 400;
    const z = -1000 + (rng() - 0.35) * 6500;
    const h = terrainSurface(x,z).height;
    if (h < 14 || h > 240) continue;
    if (Math.hypot(x, z) < 590 || Object.values(SITES).some(s=>Math.hypot(x-s.x,z-s.z)<105)) continue;
    if (terrainSlope(x, z) > 0.32) continue;
    const sc = 0.75 + rng() * 1.15;
    const rot = rng() * Math.PI * 2;
    dummy.position.set(x, h - 0.3, z);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sc, sc * (0.85 + rng() * 0.4), sc);
    dummy.updateMatrix();
    trunks.setMatrixAt(placed, dummy.matrix);
    crowns.setMatrixAt(placed, dummy.matrix);
    placed++;
  }
  trunks.count = placed; crowns.count = placed;
  trunks.frustumCulled = false; crowns.frustumCulled = false;
  scene.add(trunks, crowns);

  // A few bushes/rocks near the base edge
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x777166, roughness: 0.95, flatShading: true });
  for (let i = 0; i < 18; i++) {
    const ang = rng() * Math.PI * 2, rad = 270 + rng() * 420;
    const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
    if (isHardSurface(x, z)) continue;
    const h = terrainSurface(x,z).height;
    if (h < 3) continue;
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1.2 + rng() * 2.2, 0), rockMat);
    rock.position.set(x, h + 0.2, z); rock.scale.y = 0.55 + rng() * 0.3; rock.rotation.set(rng() * 3, rng() * 3, 0);
    scene.add(rock);
  }

  // ---------- Clouds ----------
  const clouds = new THREE.Group();
  const cloudTex = [softCloudTexture(5), softCloudTexture(17), softCloudTexture(29)];
  for (let i = 0; i < 16; i++) {
    const mat = new THREE.SpriteMaterial({ map: cloudTex[i % 3], transparent: true, opacity: 0.65 + rng() * 0.25, depthWrite: false, fog: true });
    const sp = new THREE.Sprite(mat);
    const ang = rng() * Math.PI * 2, rad = 1500 + rng() * 6500;
    sp.position.set(Math.cos(ang) * rad, 520 + rng() * 900, Math.sin(ang) * rad - 1000);
    const s = 420 + rng() * 720;
    sp.scale.set(s * 1.9, s * 0.72, 1);
    clouds.add(sp);
  }
  scene.add(clouds);

  const focus = new THREE.Vector3(0, BASE_ELEV, 0);

  return {
    scene, sun, sky, ocean, clouds, windsock, sunDir, focus,
    setNight(night) {
      sun.intensity=night?.6:3.1; hemi.intensity=night?.6:1.25; fill.intensity=night?.26:.45;
      skyMat.uniforms.uHorizon.value.setHex(night?0x263949:0xd9d6c8);
      skyMat.uniforms.uMid.value.setHex(night?0x132748:0x7fa8cf);
      skyMat.uniforms.uZenith.value.setHex(night?0x060f25:0x25528c);
      skyMat.uniforms.uSunCol.value.setHex(night?0x52647b:0xffd49a);
      oceanMat.uniforms.uFogCol.value.setHex(night?0x24364c:0xc7cdd0);
      oceanMat.uniforms.uSky.value.setHex(night?0x253955:0x88abc8);
      (scene.fog as THREE.FogExp2).color.setHex(night?0x253348:0xb8c8d2);
    },
    update(dt, elapsed, camera, focusPos, flightSeconds=0) {
      for(const [id,g] of siteGroups){const p=sitePosition(id,flightSeconds);g.position.set(p.x,p.y,p.z);}
      (ocean.material as THREE.ShaderMaterial).uniforms.uTime.value = elapsed;
      sky.position.copy(camera.position);
      // Keep the shadow frustum and sky centered around the action.
      focus.lerp(focusPos, 1 - Math.exp(-dt * 3));
      sun.target.position.copy(focus);
      sun.position.copy(focus).addScaledVector(sunDir, 120);
      // Gentle cloud drift.
      clouds.position.x = ((elapsed * 2.2) % 500) - 250;
      windsock.rotation.y = Math.sin(elapsed * 0.35) * 0.12;
    },
  };
}

export function createPadBeacon(scene: THREE.Scene): THREE.Group {
  const g = new THREE.Group();
  g.position.set(PAD01_X, BASE_ELEV + 0.5, PAD01_Z);
  const mat = new THREE.MeshBasicMaterial({ color: 0x7dffc4, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(17.8, 19.2, 64), mat);
  ring.rotation.x = -Math.PI / 2;
  g.add(ring);
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(15.5, 16.5, 320, 28, 1, true), new THREE.MeshBasicMaterial({ color: 0x7dffc4, transparent: true, opacity: 0.055, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false }));
  pillar.position.y = 160;
  g.add(pillar);
  g.visible = false;
  scene.add(g);
  return g;
}
