import * as THREE from 'three';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface OspreyPose {
  nacelleAngle: number;
  gearPos: number;
  gearDown: boolean;
  spin: number;
  rotorPower: number;
  cockpit: boolean;
  rollInput: number;
  pitchInput: number;
  yawInput: number;
  elapsed: number;
  airborne: boolean;
}

function makeMat(color: number, roughness = 0.65, metalness = 0.3): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function loftGeometry(stations: { z: number; rx: number; ry: number; cy: number }[], segs = 20, inflate = 1, a0 = 0, a1 = Math.PI * 2, caps = true): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const closed = Math.abs(a1 - a0 - Math.PI * 2) < 1e-4;
  const cols = segs + 1;
  for (const st of stations) {
    for (let j = 0; j <= segs; j++) {
      const a = a0 + (a1 - a0) * (j / segs);
      positions.push(st.rx * inflate * Math.cos(a), st.cy + st.ry * inflate * Math.sin(a), st.z);
    }
  }
  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
      // Outward-facing winding.
      indices.push(a, b, c, b, d, c);
    }
  }
  if (caps && closed) {
    for (const end of [0, stations.length - 1]) {
      const st = stations[end];
      const centerIdx = positions.length / 3;
      positions.push(0, st.cy, st.z + (end === 0 ? -0.06 : 0.06));
      const base = end * cols;
      for (let j = 0; j < segs; j++) {
        if (end === 0) indices.push(centerIdx, base + j + 1, base + j);
        else indices.push(centerIdx, base + j, base + j + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

interface AirfoilStation { x: number; yOff: number; zLE: number; chord: number; tr: number; }

function airfoilRing(n: number): { fx: number; fy: number }[] {
  // Closed loop of 2n points: top from LE to TE, bottom from TE back to LE (no duplicate endpoints).
  const top: { fx: number; fy: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const fx = 0.5 * (1 - Math.cos((Math.PI * i) / n));
    const yt = 5 * 0.1 * 1 * (0.2969 * Math.sqrt(fx) - 0.126 * fx - 0.3516 * fx * fx + 0.2843 * fx ** 3 - 0.1015 * fx ** 4);
    top.push({ fx, fy: yt });
  }
  const ring: { fx: number; fy: number }[] = [];
  for (let i = 0; i <= n; i++) ring.push(top[i]);
  for (let i = n - 1; i >= 1; i--) ring.push({ fx: top[i].fx, fy: -top[i].fy });
  return ring;
}

function liftingSurfaceGeometry(stations: AirfoilStation[], n = 7): THREE.BufferGeometry {
  const profile = airfoilRing(n); // fy normalised to thickness ratio 0.10 -> scale by tr/0.10
  const ringLen = profile.length;
  const positions: number[] = [];
  const indices: number[] = [];
  for (const st of stations) {
    const k = st.tr / 0.10;
    for (const p of profile) {
      positions.push(st.x, st.yOff + p.fy * k * st.chord, st.zLE + p.fx * st.chord);
    }
  }
  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < ringLen; j++) {
      const j2 = (j + 1) % ringLen;
      const a = i * ringLen + j, b = i * ringLen + j2, c = a + ringLen, d = b + ringLen;
      indices.push(a, b, c, b, d, c);
    }
  }
  // Tip caps
  for (const end of [0, stations.length - 1]) {
    const st = stations[end];
    const ci = positions.length / 3;
    positions.push(st.x, st.yOff, st.zLE + st.chord * 0.45);
    const base = end * ringLen;
    for (let j = 0; j < ringLen; j++) {
      const k = (j + 1) % ringLen;
      if (end === 0) indices.push(ci, base + k, base + j);
      else indices.push(ci, base + j, base + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function bladeGeometry(): THREE.BufferGeometry {
  const stations = [
    { r: 0.40, c: 0.40, t: 0.15, tw: 0.42, sw: 0.0 },
    { r: 1.20, c: 0.64, t: 0.12, tw: 0.34, sw: 0.02 },
    { r: 2.60, c: 0.74, t: 0.10, tw: 0.25, sw: 0.07 },
    { r: 4.20, c: 0.66, t: 0.08, tw: 0.18, sw: 0.15 },
    { r: 5.20, c: 0.52, t: 0.065, tw: 0.14, sw: 0.20 },
    { r: 5.72, c: 0.26, t: 0.045, tw: 0.12, sw: 0.23 },
  ];
  const K = 8;
  const positions: number[] = [];
  const indices: number[] = [];
  for (const st of stations) {
    for (let k = 0; k < K; k++) {
      const a = (k / K) * Math.PI * 2;
      const lx = Math.cos(a) * st.c * 0.5;
      const lz = Math.sin(a) * st.t * 0.5;
      // Twist around the blade's radial (Y) axis.
      const x = lx * Math.cos(st.tw) - lz * Math.sin(st.tw) + st.sw;
      const z = lx * Math.sin(st.tw) + lz * Math.cos(st.tw);
      positions.push(x, st.r, z);
    }
  }
  for (let i = 0; i < stations.length - 1; i++) {
    for (let k = 0; k < K; k++) {
      const k2 = (k + 1) % K;
      const a = i * K + k, b = i * K + k2, c = a + K, d = b + K;
      indices.push(a, c, b, b, c, d);
    }
  }
  // Simple end caps
  for (const end of [0, stations.length - 1]) {
    const r = stations[end].r;
    const ci = positions.length / 3;
    positions.push(stations[end].sw, r, 0);
    const base = end * K;
    for (let k = 0; k < K; k++) {
      const k2 = (k + 1) % K;
      if (end === 0) indices.push(ci, base + k, base + k2);
      else indices.push(ci, base + k2, base + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function blurTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d')!;
  const cx = 128, cy = 128;
  const gr = g.createRadialGradient(cx, cy, 6, cx, cy, 126);
  gr.addColorStop(0, 'rgba(180,190,186,0.03)');
  gr.addColorStop(0.3, 'rgba(200,208,204,0.10)');
  gr.addColorStop(0.84, 'rgba(215,220,216,0.20)');
  gr.addColorStop(0.955, 'rgba(255,199,86,0.42)');
  gr.addColorStop(1, 'rgba(255,199,86,0)');
  g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, 126, 0, Math.PI * 2); g.fill();
  g.save(); g.translate(cx, cy);
  for (let k = 0; k < 3; k++) {
    g.save(); g.rotate((k * Math.PI * 2) / 3);
    const bg = g.createLinearGradient(0, -14, 0, -122);
    bg.addColorStop(0, 'rgba(15,19,21,0)');
    bg.addColorStop(0.35, 'rgba(15,19,21,0.28)');
    bg.addColorStop(0.9, 'rgba(15,19,21,0.36)');
    bg.addColorStop(1, 'rgba(15,19,21,0)');
    g.fillStyle = bg;
    g.beginPath(); g.moveTo(6, -16); g.quadraticCurveTo(22, -70, 12, -122); g.lineTo(-10, -122); g.quadraticCurveTo(-10, -70, -6, -16); g.closePath(); g.fill();
    g.restore();
  }
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function liveryTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 200;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 1024, 200);
  g.fillStyle = 'rgba(222,225,214,0.84)';
  g.textBaseline = 'middle';
  g.font = '900 132px "Arial Narrow", Arial, sans-serif';
  g.fillText('V-22', 24, 104);
  g.font = '700 66px "Arial Narrow", Arial, sans-serif';
  g.fillText('OSPREY', 292, 84);
  g.font = '600 36px Arial, sans-serif';
  g.fillStyle = 'rgba(222,225,214,0.65)';
  g.fillText('TILTROTOR  ·  166482', 296, 142);
  // Low-visibility star-and-bars style roundel.
  g.strokeStyle = 'rgba(222,225,214,0.8)'; g.lineWidth = 9; g.fillStyle = 'rgba(222,225,214,0.8)';
  const cx = 890, cy = 100;
  g.beginPath(); g.arc(cx, cy, 54, 0, Math.PI * 2); g.stroke();
  g.fillRect(cx - 98, cy - 15, 44, 30); g.fillRect(cx + 54, cy - 15, 44, 30);
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? 38 : 15;
    g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function dashTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 320;
  const g = c.getContext('2d')!;
  g.fillStyle = '#070b0c'; g.fillRect(0, 0, 1024, 320);
  const drawDisplay = (x: number, w: number, kind: number) => {
    g.fillStyle = '#0b1a16'; g.fillRect(x, 26, w, 268);
    g.strokeStyle = '#26332f'; g.lineWidth = 5; g.strokeRect(x, 26, w, 268);
    g.strokeStyle = '#82f3b0'; g.fillStyle = '#82f3b0';
    if (kind === 0) {
      // PFD: horizon, pitch ladder, speed & altitude blocks
      g.save(); g.beginPath(); g.rect(x + 12, 38, w - 24, 244); g.clip();
      g.translate(x + w / 2, 160); g.rotate(-0.08);
      g.fillStyle = 'rgba(66,122,150,0.55)'; g.fillRect(-w, -200, w * 2, 200);
      g.fillStyle = 'rgba(104,86,48,0.58)'; g.fillRect(-w, 0, w * 2, 200);
      g.strokeStyle = '#d9ffe7'; g.lineWidth = 3; g.beginPath(); g.moveTo(-w, 0); g.lineTo(w, 0); g.stroke();
      for (let k = -3; k <= 3; k++) {
        if (k === 0) continue;
        g.strokeStyle = 'rgba(190,255,214,0.8)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(-42 + Math.abs(k) * 8, k * 24); g.lineTo(42 - Math.abs(k) * 8, k * 24); g.stroke();
      }
      g.restore();
      // Aircraft symbol
      g.strokeStyle = '#ffcf5e'; g.lineWidth = 5; g.beginPath();
      g.moveTo(x + w / 2 - 58, 160); g.lineTo(x + w / 2 - 18, 160); g.lineTo(x + w / 2 - 10, 152); g.moveTo(x + w / 2 + 58, 160); g.lineTo(x + w / 2 + 18, 160); g.lineTo(x + w / 2 + 10, 152); g.stroke();
      g.beginPath(); g.arc(x + w / 2, 160, 5, 0, Math.PI * 2); g.fill();
      // Tape boxes
      g.fillStyle = '#07100d'; g.fillRect(x + 16, 48, 72, 34); g.fillRect(x + w - 88, 48, 72, 34); g.fillRect(x + 16, 236, 72, 34); g.fillRect(x + w - 88, 236, 72, 34);
      g.strokeStyle = '#4e8a6b'; g.lineWidth = 2; g.strokeRect(x + 16, 48, 72, 34); g.strokeRect(x + w - 88, 48, 72, 34); g.strokeRect(x + 16, 236, 72, 34); g.strokeRect(x + w - 88, 236, 72, 34);
      g.font = '600 20px monospace'; g.textAlign = 'center'; g.fillStyle = '#9dffc4';
      g.fillText('KIAS', x + 52, 44); g.fillText('ALT', x + w - 52, 44);
      g.font = '700 24px monospace'; g.fillStyle = '#e8fff1';
      g.fillText('145', x + 52, 73); g.fillText('084', x + w - 52, 73);
      g.fillText('247', x + 52, 261); g.fillText('25', x + w - 52, 261);
      // arc gauge bottom
      g.strokeStyle = '#82f3b0'; g.lineWidth = 3; g.beginPath(); g.arc(x + w / 2, 322, 82, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
    } else {
      // Engine / systems display: two nacelle arcs and torque bars
      g.font = '700 26px "Arial Narrow", Arial, sans-serif'; g.textAlign = 'left'; g.fillStyle = '#9dffc4';
      g.fillText('PROPROTOR', x + 20, 58); g.fillText('ENGINE', x + w - 160, 58);
      for (let e = 0; e < 2; e++) {
        const cx = x + w * 0.27 + e * w * 0.46, cy = 190;
        g.strokeStyle = '#27483b'; g.lineWidth = 12; g.beginPath(); g.arc(cx, cy, 58, Math.PI * 0.8, Math.PI * 2.2); g.stroke();
        g.strokeStyle = e === 0 ? '#ffc45a' : '#82f3b0'; g.beginPath(); g.arc(cx, cy, 58, Math.PI * 0.8, Math.PI * (1.7 + e * 0.12)); g.stroke();
        g.fillStyle = '#eafff2'; g.font = '700 34px monospace'; g.textAlign = 'center';
        g.fillText(e === 0 ? '90°' : '90°', cx, cy + 12);
        g.font = '600 18px monospace'; g.fillStyle = '#8ab49d';
        g.fillText(e === 0 ? 'LEFT' : 'RIGHT', cx, cy + 96);
      }
      g.fillStyle = '#82f3b0'; g.font = '600 22px monospace'; g.textAlign = 'left';
      g.fillText('TRQ', x + 24, 270); g.fillText('TRQ', x + w / 2 + 22, 270);
      g.fillStyle = '#27483b'; g.fillRect(x + 84, 252, 140, 16); g.fillRect(x + w / 2 + 86, 252, 140, 16);
      g.fillStyle = '#ffc45a'; g.fillRect(x + 84, 252, 100, 16); g.fillStyle = '#82f3b0'; g.fillRect(x + w / 2 + 86, 252, 97, 16);
    }
  };
  drawDisplay(26, 330, 0);
  drawDisplay(372, 280, 1);
  drawDisplay(668, 330, 0);
  // annunciators
  g.fillStyle = '#14231e'; g.fillRect(372, 0, 280, 22);
  for (let i = 0; i < 5; i++) { g.fillStyle = i === 2 ? '#ffc45a' : '#3e6b56'; g.fillRect(386 + i * 50, 7, 32, 8); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class OspreyModel {
  group = new THREE.Group();
  nacellePivots: THREE.Group[] = [];
  rotorGroups: THREE.Group[] = [];
  blurMats: THREE.MeshBasicMaterial[] = [];
  gearLegs: { group: THREE.Group; side: number; nose: boolean }[] = [];
  flaperons: { mesh: THREE.Mesh; side: number }[] = [];
  cockpitGroup = new THREE.Group();
  beaconMat: THREE.MeshBasicMaterial;
  navRed!: THREE.MeshBasicMaterial;
  navGreen!: THREE.MeshBasicMaterial;
  tailLightMat!: THREE.MeshBasicMaterial;
  private spin = 0;

  constructor() {
    const bodyMat = makeMat(0x4c5650, 0.6, 0.36);
    const bodyDark = makeMat(0x3d4641, 0.62, 0.4);
    const metalMat = makeMat(0x747b7c, 0.34, 0.85);
    const darkMetal = makeMat(0x22272a, 0.38, 0.8);
    const bladeMat = makeMat(0x14181b, 0.46, 0.52);
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0e2028, roughness: 0.06, metalness: 0.82 });
    const rubberMat = makeMat(0x151718, 0.9, 0.05);
    const interiorMat = makeMat(0x161b1d, 0.85, 0.1);

    // ---------------- Fuselage ----------------
    const fus = loftGeometry([
      { z: -9.0, rx: 0.18, ry: 0.15, cy: -0.52 },
      { z: -8.55, rx: 0.76, ry: 0.58, cy: -0.45 },
      { z: -7.8, rx: 1.05, ry: 0.79, cy: -0.32 },
      { z: -6.4, rx: 1.25, ry: 0.95, cy: -0.16 },
      { z: -4.2, rx: 1.36, ry: 1.12, cy: -0.03 },
      { z: -1.0, rx: 1.40, ry: 1.22, cy: 0.02 },
      { z: 2.0, rx: 1.36, ry: 1.22, cy: 0.04 },
      { z: 4.2, rx: 1.12, ry: 1.05, cy: 0.16 },
      { z: 5.8, rx: 0.82, ry: 0.85, cy: 0.4 },
      { z: 7.4, rx: 0.55, ry: 0.68, cy: 0.66 },
      { z: 8.8, rx: 0.34, ry: 0.52, cy: 0.92 },
    ], 22);
    const fuselage = new THREE.Mesh(fus, bodyMat);
    fuselage.castShadow = true; fuselage.receiveShadow = true;
    this.group.add(fuselage);

    // Cockpit canopy shell (dark glass, partial upper loft)
    const canopy = new THREE.Mesh(loftGeometry([
      { z: -8.56, rx: 0.76, ry: 0.59, cy: -0.45 },
      { z: -8.1, rx: 0.95, ry: 0.72, cy: -0.36 },
      { z: -7.2, rx: 1.18, ry: 0.9, cy: -0.23 },
      { z: -6.32, rx: 1.29, ry: 1.02, cy: -0.13 },
      { z: -5.98, rx: 1.30, ry: 1.03, cy: -0.1 },
    ], 20, 1.022, 0.27, Math.PI - 0.27, false), glassMat);
    canopy.castShadow = false;
    this.group.add(canopy);
    // Canopy frame ring at rear of glazing and center spine
    const frameMat = bodyDark;
    const rearBow = new THREE.Mesh(new THREE.TorusGeometry(1.31, 0.06, 6, 28, Math.PI * 0.92), frameMat);
    rearBow.rotation.set(Math.PI / 2, 0, 0.13);
    rearBow.position.set(0, -0.1, -5.98);
    rearBow.scale.set(1.0, 1.03, 1);
    this.group.add(rearBow);
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.06, 2.35), bodyDark);
    spine.position.set(0, 0.69, -7.42); spine.rotation.x = 0.38; this.group.add(spine);

    // Chin windows / sensor blisters
    const blisterMat = glassMat;
    for (const sx of [-1, 1]) {
      const bl = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 8), blisterMat);
      bl.position.set(sx * 0.78, -0.62, -7.55); bl.scale.set(0.8, 0.7, 1.25); this.group.add(bl);
    }

    // Radome tip
    const radome = new THREE.Mesh(loftGeometry([
      { z: -9.08, rx: 0.1, ry: 0.09, cy: -0.53 },
      { z: -8.86, rx: 0.42, ry: 0.34, cy: -0.5 },
      { z: -8.52, rx: 0.7, ry: 0.54, cy: -0.45 },
      { z: -8.3, rx: 0.82, ry: 0.63, cy: -0.4 },
    ], 20), makeMat(0x262c2d, 0.5, 0.3));
    radome.scale.set(1.035, 1.035, 1);
    this.group.add(radome);

    // Livery decals on both sides
    const liveryTex = liveryTexture();
    for (const side of [-1, 1]) {
      const mat = new THREE.MeshBasicMaterial({ map: liveryTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, toneMapped: true });
      const decal = new THREE.Mesh(new THREE.PlaneGeometry(4.7, 0.92), mat);
      decal.position.set(side * 1.412, 0.08, -1.25);
      decal.rotation.y = side * Math.PI / 2;
      this.group.add(decal);
    }

    // Sponsons (lower side fairings that house the main gear)
    for (const sx of [-1, 1]) {
      const spon = new THREE.Mesh(new THREE.CapsuleGeometry(0.56, 3.6, 6, 14), bodyDark);
      spon.rotation.x = Math.PI / 2;
      spon.position.set(sx * 1.48, -0.78, 0.95);
      spon.scale.set(0.86, 1.0, 0.96);
      spon.castShadow = true;
      this.group.add(spon);
    }

    // Rear ramp outline and side door detail
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.15, 0.12), bodyDark);
    ramp.position.set(0, 0.05, 4.73); ramp.rotation.x = -0.52; this.group.add(ramp);
    for (const sx of [-1, 1]) {
      const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.8, 1.1), darkMetal);
      doorFrame.position.set(sx * 1.395, 0.12, 2.8); this.group.add(doorFrame);
    }

    // ---------------- Wing ----------------
    const WING_Y = 1.52;
    const wingStations: AirfoilStation[] = [];
    const wingDefs = [
      { s: -1.0, c: 1.7 }, { s: -0.86, c: 2.0 }, { s: -0.55, c: 2.5 }, { s: -0.25, c: 3.2 },
      { s: 0, c: 3.6 }, { s: 0.25, c: 3.2 }, { s: 0.55, c: 2.5 }, { s: 0.86, c: 2.0 }, { s: 1.0, c: 1.7 },
    ];
    for (const w of wingDefs) {
      const t = Math.abs(w.s);
      const x = w.s * 7.15;
      const chord = w.s === 0 ? 3.6 : (w.s > 0 ? 2.2 : 2.2) + (3.6 - 2.2) * (1 - t) + (Math.abs(w.s) > 0.9 ? (2.2 - 1.75) * (t - 0.9) * 10 : 0);
      // Simpler, smoother taper: clamp root bulge near fuselage.
      const ch = 2.2 + (3.6 - 2.2) * Math.pow(1 - t, 1.2);
      const le = -1.05 + 0.85 * t;
      wingStations.push({ x, yOff: 0.34 * t, zLE: le, chord: ch, tr: 0.155 - 0.02 * t });
    }
    // Mirror-correct LE for negative side
    for (const st of wingStations) if (st.x < 0) st.zLE = -1.05 + 0.85 * Math.abs(st.x / 7.15);
    const wing = new THREE.Mesh(liftingSurfaceGeometry(wingStations, 9), bodyMat);
    wing.position.y = WING_Y;
    wing.castShadow = true;
    this.group.add(wing);
    // Wing root fairing
    const wingRoot = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 3.4, 5, 12), bodyMat);
    wingRoot.rotation.x = Math.PI / 2; wingRoot.position.set(0, WING_Y + 0.08, 0.72); wingRoot.scale.set(1.0, 1.5, 0.8); wingRoot.castShadow = true; this.group.add(wingRoot);

    // Flaperons on trailing edge
    for (const side of [-1, 1]) {
      const flap = new THREE.Mesh(new THREE.BoxGeometry(3.3, 0.075, 0.58), bodyDark);
      const fx = side * 3.65;
      const t = Math.abs(fx / 7.15);
      flap.position.set(fx, WING_Y + 0.34 * t + 0.03, 2.12);
      flap.castShadow = true;
      this.group.add(flap);
      this.flaperons.push({ mesh: flap, side });
    }

    // ---------------- Tail ----------------
    const tailY = 1.42;
    const tailStations: AirfoilStation[] = [];
    for (const s of [-1, -0.55, 0, 0.55, 1]) {
      const t = Math.abs(s);
      tailStations.push({ x: s * 2.9, yOff: t * 0.04, zLE: 7.55 + t * 0.36, chord: 1.9 - t * 0.55, tr: 0.12 });
    }
    const hTail = new THREE.Mesh(liftingSurfaceGeometry(tailStations, 7), bodyMat);
    hTail.position.set(0, tailY, 0);
    hTail.castShadow = true;
    this.group.add(hTail);

    // Twin vertical fins, canted outward.
    const finGeo = liftingSurfaceGeometry([
      { x: 0, yOff: 0, zLE: 7.2, chord: 2.35, tr: 0.11 },
      { x: 0.9, yOff: 0, zLE: 7.62, chord: 1.95, tr: 0.105 },
      { x: 1.8, yOff: 0, zLE: 8.08, chord: 1.5, tr: 0.095 },
      { x: 2.55, yOff: 0, zLE: 8.46, chord: 1.05, tr: 0.085 },
    ], 7);
    for (const side of [-1, 1]) {
      const fin = new THREE.Mesh(finGeo, bodyMat);
      fin.rotation.z = Math.PI / 2 - side * -0.22 * -1; // mirrored cant
      fin.rotation.z = Math.PI / 2 - side * 0.22;
      fin.position.set(side * 2.62, tailY - 0.15, 0);
      fin.castShadow = true;
      this.group.add(fin);
      // Fin tip light
      const navMat = new THREE.MeshBasicMaterial({ color: side < 0 ? 0xff493d : 0x48ff8a, toneMapped: false });
      if (side < 0) this.navRed = navMat; else this.navGreen = navMat;
      const nav = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), navMat);
      nav.position.set(side * (2.62 + Math.sin(0.22) * 2.55), tailY - 0.15 + Math.cos(0.22) * 2.55, 8.95);
      this.group.add(nav);
      // Rudder accent
      const rud = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.2, 0.44), bodyDark);
      rud.position.set(side * 2.78, tailY + 1.05, 9.0); rud.rotation.z = -side * 0.22; rud.castShadow = true; this.group.add(rud);
    }
    // Tail cone / aft boom blending toward stabilizer
    const tailCone = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.6, 3.2, 12), bodyMat);
    tailCone.rotation.x = Math.PI / 2 + 0.22; tailCone.position.set(0, 0.82, 7.75); this.group.add(tailCone);

    // White tail position light
    this.tailLightMat = new THREE.MeshBasicMaterial({ color: 0xfff6dc, toneMapped: false });
    const tailLight = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), this.tailLightMat);
    tailLight.position.set(0, 1.05, 9.2); this.group.add(tailLight);

    // Anti-collision beacon on the spine
    this.beaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b2f, toneMapped: false });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), this.beaconMat);
    beacon.position.set(0, 1.58, 1.7); this.group.add(beacon);
    const beacon2 = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), this.beaconMat);
    beacon2.position.set(0, -1.25, 2.4); this.group.add(beacon2);

    // ---------------- Nacelles & proprotors ----------------
    const bladeGeo = bladeGeometry();
    const bTex = blurTexture();
    for (const side of [-1, 1]) {
      const px = side * 7.18, py = WING_Y + 0.34, pz = 0.28;
      // Fixed wingtip collar fairing
      const collar = new THREE.Mesh(new THREE.SphereGeometry(0.68, 14, 10), bodyDark);
      collar.scale.set(0.8, 0.95, 1.1); collar.position.set(side * 7.12, py, pz + 0.25); collar.castShadow = true; this.group.add(collar);

      const pivot = new THREE.Group();
      pivot.position.set(px, py, pz);
      this.group.add(pivot);
      this.nacellePivots.push(pivot);

      // Engine pod (local -Z is thrust direction; +Y becomes thrust direction after 90° rotation)
      const pod = new THREE.Mesh(new THREE.CapsuleGeometry(0.62, 1.55, 7, 16), bodyDark);
      pod.rotation.x = Math.PI / 2; pod.position.set(0, 0.05, 0.25); pod.scale.set(0.92, 1, 0.92); pod.castShadow = true; pivot.add(pod);
      const podStripe = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 0.22, 18), makeMat(0x24292a, 0.5, 0.6));
      podStripe.rotation.x = Math.PI / 2; podStripe.position.set(0, 0.05, 0.35); podStripe.scale.set(0.94, 1, 0.94); pivot.add(podStripe);
      const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.52, 0.9, 18), darkMetal);
      exhaust.rotation.x = Math.PI / 2; exhaust.position.set(0, 0.05, 1.72); pivot.add(exhaust);
      const exhaustInner = new THREE.Mesh(new THREE.CircleGeometry(0.3, 16), new THREE.MeshBasicMaterial({ color: 0x08090a }));
      exhaustInner.position.set(0, 0.05, 2.18); pivot.add(exhaustInner);
      // Intake on the upper shoulder
      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 1.25), darkMetal);
      intake.position.set(0, 0.64, 0.28); pivot.add(intake);
      const intakeMouth = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.15), new THREE.MeshBasicMaterial({ color: 0x060809 }));
      intakeMouth.position.set(0, 0.66, -0.39); intakeMouth.rotation.x = -0.45; pivot.add(intakeMouth);
      // Gearbox nose
      const gearbox = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.52, 0.55, 18), metalMat);
      gearbox.rotation.x = Math.PI / 2; gearbox.position.set(0, 0.05, -1.15); pivot.add(gearbox);
      const spinner = new THREE.Mesh(new THREE.ConeGeometry(0.4, 0.82, 20), darkMetal);
      spinner.rotation.x = -Math.PI / 2; spinner.position.set(0, 0.05, -2.05); pivot.add(spinner);
      // Yellow tip band on the spinner
      const spinBand = new THREE.Mesh(new THREE.CylinderGeometry(0.39, 0.4, 0.09, 20), makeMat(0xdcae42, 0.55, 0.35));
      spinBand.rotation.x = Math.PI / 2; spinBand.position.set(0, 0.05, -1.72); pivot.add(spinBand);

      const rotor = new THREE.Group();
      rotor.position.set(0, 0.05, -1.68);
      pivot.add(rotor);
      this.rotorGroups.push(rotor);
      for (let k = 0; k < 3; k++) {
        const b = new THREE.Mesh(bladeGeo, bladeMat);
        b.rotation.z = (k * Math.PI * 2) / 3 + (side < 0 ? 0.4 : 0);
        b.castShadow = true;
        rotor.add(b);
        // Yellow blade tip
        const tip = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.26, 0.075), makeMat(0xe0b347, 0.55, 0.3));
        tip.position.set(0.215, 5.56, 0); tip.rotation.y = 0.13;
        const holder = new THREE.Group(); holder.rotation.z = (k * Math.PI * 2) / 3 + (side < 0 ? 0.4 : 0); holder.add(tip); rotor.add(holder);
      }
      // Motion-blur disc
      const blurMat = new THREE.MeshBasicMaterial({ map: bTex, transparent: true, opacity: 0.46, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
      const blur = new THREE.Mesh(new THREE.CircleGeometry(5.78, 48), blurMat);
      blur.position.set(0, 0.05, -1.7);
      blur.renderOrder = 3;
      pivot.add(blur);
      this.blurMats.push(blurMat);
      // Nacelle nav light
      const nav = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), side < 0 ? this.navRed : this.navGreen);
      nav.position.set(side * 0.55, -0.2, -0.4); pivot.add(nav);
    }

    // ---------------- Landing gear ----------------
    const makeWheel = (r: number, w: number): THREE.Group => {
      const g = new THREE.Group();
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 20), rubberMat);
      tire.rotation.z = Math.PI / 2; tire.castShadow = true; g.add(tire);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.48, r * 0.48, w + 0.03, 14), metalMat);
      hub.rotation.z = Math.PI / 2; g.add(hub);
      return g;
    };
    // Nose gear leg (twin wheels)
    {
      const leg = new THREE.Group();
      leg.position.set(0, -0.9, -5.55); // hinge
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.72, 10), metalMat);
      strut.position.set(0, -0.33, -0.34); strut.castShadow = true; leg.add(strut);
      const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.7, 6), darkMetal);
      brace.rotation.x = 0.6; brace.position.set(0, -0.2, -0.08); leg.add(brace);
      for (const sx of [-0.2, 0.2]) { const w = makeWheel(0.33, 0.19); w.position.set(sx, -0.65, -0.34); leg.add(w); }
      this.group.add(leg);
      this.gearLegs.push({ group: leg, side: 0, nose: true });
    }
    // Main gear legs
    for (const side of [-1, 1]) {
      const leg = new THREE.Group();
      leg.position.set(side * 1.58, -0.62, 2.02);
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.85, 10), metalMat);
      strut.position.set(0, -0.4, 0); strut.castShadow = true; leg.add(strut);
      const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.7, 6), darkMetal);
      brace.rotation.z = side * 0.6; brace.position.set(-side * 0.14, -0.25, 0.1); leg.add(brace);
      const w = makeWheel(0.46, 0.32); w.position.set(0, -0.84, 0.02); leg.add(w);
      this.group.add(leg);
      this.gearLegs.push({ group: leg, side, nose: false });
    }

    // ---------------- Cockpit interior (visible only in cockpit view) ----------------
    this.cockpitGroup.visible = false;
    this.group.add(this.cockpitGroup);
    {
      const dashBack = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.56, 0.36), interiorMat);
      dashBack.position.set(0, -0.05, -7.32); this.cockpitGroup.add(dashBack);
      const glare = new THREE.Mesh(new THREE.BoxGeometry(2.44, 0.1, 0.85), interiorMat);
      glare.position.set(0, 0.3, -7.28); glare.rotation.x = -0.08; this.cockpitGroup.add(glare);
      const mfdMat = new THREE.MeshBasicMaterial({ map: dashTexture(), toneMapped: false });
      const mfd = new THREE.Mesh(new THREE.PlaneGeometry(2.05, 0.6), mfdMat);
      mfd.position.set(0, 0.01, -7.125); mfd.rotation.x = -0.08;
      // Parent a small group so the screen faces the pilot correctly.
      this.cockpitGroup.add(mfd);
      const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.48, 1.4), interiorMat);
      pedestal.position.set(0, -0.4, -6.75); this.cockpitGroup.add(pedestal);
      const quad = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.2, 0.35), darkMetal);
      quad.position.set(0, -0.16, -6.55); quad.rotation.x = -0.25; this.cockpitGroup.add(quad);
      // canopy frame / windshield posts
      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.25, 0.075, 0.24), interiorMat);
      roof.position.set(0, 0.86, -6.68); this.cockpitGroup.add(roof);
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.92, 0.12), interiorMat);
        pillar.position.set(side * 0.92, 0.43, -6.65); pillar.rotation.z = side * 0.32; this.cockpitGroup.add(pillar);
        const sidePanel = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.72, 1.8), interiorMat);
        sidePanel.position.set(side * 1.1, -0.16, -6.45); this.cockpitGroup.add(sidePanel);
      }
      const glareTrim = new THREE.Mesh(new THREE.BoxGeometry(2.46, 0.03, 0.06), makeMat(0x3a4142, 0.4, 0.6));
      glareTrim.position.set(0, 0.36, -6.86); this.cockpitGroup.add(glareTrim);
      // A subtle green instrument glow panel above the dash.
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.05), new THREE.MeshBasicMaterial({ color: 0x7dffc4, transparent: true, opacity: 0.45, toneMapped: false }));
      glow.position.set(0, 0.32, -7.17); this.cockpitGroup.add(glow);
    }

    // Initial pose
    this.group.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.frustumCulled = true; } });
  }

  update(dt: number, pose: OspreyPose): void {
    const a = (pose.nacelleAngle * Math.PI) / 180;
    this.nacellePivots[0].rotation.x = a;
    this.nacellePivots[1].rotation.x = a;

    this.spin += dt * (8 + 26 * (1 - clamp(pose.rotorPower, 0, 1))) * (0.35 + pose.rotorPower * 0.65);
    // Left/right proprotors turn in opposite directions.
    this.rotorGroups[0].rotation.z = this.spin;
    this.rotorGroups[1].rotation.z = -this.spin + 0.7;
    for (const m of this.blurMats) m.opacity = 0.28 + 0.2 * clamp(pose.rotorPower, 0, 1);

    // Landing gear animation (fold up into fuselage).
    const gp = clamp(pose.gearPos, 0, 1);
    for (const leg of this.gearLegs) {
      leg.group.visible = gp > 0.03;
      if (leg.nose) leg.group.rotation.x = -(1 - gp) * 1.45;
      else leg.group.rotation.z = leg.side * (1 - gp) * 1.35;
    }

    // Flight control surface movement.
    const pitchUp = -pose.pitchInput;
    for (const f of this.flaperons) {
      const defl = pose.rollInput * f.side * 0.32 + pitchUp * 0.34;
      f.mesh.rotation.x = -defl;
      f.mesh.position.y += 0; // keep reference
    }

    this.cockpitGroup.visible = pose.cockpit;
    // Beacon pulses; nav lights steady.
    const pulse = 0.35 + 0.65 * Math.pow(Math.max(0, Math.sin(pose.elapsed * 3.4)), 6);
    this.beaconMat.color.setRGB(1.0 * pulse + 0.15, 0.16 * pulse, 0.12 * pulse);
  }
}
