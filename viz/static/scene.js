// Monde 3D : aéroport (piste, terminal, portes, avions, bus, file de sûreté) et couche
// « système distribué » (les 4 nœuds et les messages TCP qui circulent entre eux).
// Aucune logique métier ici : app.js lit les journaux et appelle les méthodes de World.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// --- Repères (1 unité = 5 m le long du terminal) ---------------------------
const S = 0.2, X0 = -120;
const STAND_Z = 9, ROAD_Z = 19, DEPOT_Z = 24, TAXI_Z = 32, HOLD_Z = 44, RUNWAY_Z = 62;
const AIR_CENTER = new THREE.Vector3(70, 34, 80), AIR_R = 28;

export const MSG_COLORS = {
  FLIGHT_DELAY: 0xffb020, GATE_UNAVAILABLE: 0xff5a5a, QUEUE_UPDATE: 0xb388ff,
  RISK_REQUEST: 0x36c5f0, RISK_RESULT: 0x2ee6a6, GATE_REQUEST: 0xffd166,
  GATE_ASSIGNED: 0xf4a261, PAX_ACTION: 0xff7ab6, PAX_DONE: 0xc77dff,
  SECURITY_ALERT: 0xff2d55, DECISION: 0xffffff, PING: 0x888888, PONG: 0x888888,
};
export const LEVEL_COLORS = { CRITIQUE: 0xff3b5c, SURVEILLE: 0xffb020, AUCUNE: 0x2ee6a6 };
export const NODE_INFO = {
  flight:    { title: 'Vols et ressources', color: 0x4cc9ff, pos: [-54, 52, -72] },
  ai:        { title: 'IA — prédiction',    color: 0x2ee6a6, pos: [-20, 60, -96] },
  decision:  { title: 'Décision',           color: 0xffd166, pos: [20, 60, -96] },
  passenger: { title: 'Passagers',          color: 0xc77dff, pos: [54, 52, -72] },
  injector:  { title: 'Injecteur',          color: 0xff9f43, pos: [0, 40, -44] },
};

const hex = (c) => '#' + new THREE.Color(c).getHexString();
const rgba = (c, a) => { const k = new THREE.Color(c); return `rgba(${k.r * 255 | 0},${k.g * 255 | 0},${k.b * 255 | 0},${a})`; };
const lerpAngle = (a, b, t) => { let d = ((b - a + Math.PI) % (2 * Math.PI)) - Math.PI; if (d < -Math.PI) d += 2 * Math.PI; return a + d * t; };

// --- Étiquettes (sprites dessinés sur un canvas) ----------------------------
function makeLabel(lines, opts = {}) {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true }));
  sprite.renderOrder = 20;
  sprite.layers.set(1);  // calque 1 : masquable par la caméra (plan sur le tableau du hall)
  sprite.center.set(0.5, 0);
  const base = { bg: 'rgba(10,16,30,0.82)', fg: '#e8f0ff', sub: 'rgba(215,225,250,0.8)', border: null, height: 2.6, size: 34 };
  sprite.userData.set = (ls, o = {}) => {
    const opt = { ...base, ...opts, ...o };
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = (i) => `${i === 0 ? 700 : 500} ${i === 0 ? opt.size : Math.round(opt.size * 0.78)}px "Segoe UI", system-ui, sans-serif`;
    let w = 0;
    ls.forEach((l, i) => { ctx.font = font(i); w = Math.max(w, ctx.measureText(l).width); });
    const lh = opt.size * 1.2, pad = opt.size * 0.45;
    canvas.width = Math.ceil(w + pad * 2);
    canvas.height = Math.ceil(ls.length * lh + pad * 0.9);
    ctx.fillStyle = opt.bg;
    ctx.beginPath(); ctx.roundRect(2, 2, canvas.width - 4, canvas.height - 4, opt.size * 0.35); ctx.fill();
    if (opt.border) { ctx.strokeStyle = opt.border; ctx.lineWidth = 4; ctx.stroke(); }
    ctx.textBaseline = 'middle';
    ls.forEach((l, i) => {
      ctx.font = font(i);
      ctx.fillStyle = i === 0 ? opt.fg : opt.sub;
      ctx.fillText(l, pad, pad * 0.45 + lh * (i + 0.5));
    });
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    sprite.material.map?.dispose();
    sprite.material.map = tex;
    sprite.material.needsUpdate = true;
    const k = opt.height / lh;
    sprite.scale.set(canvas.width * k, canvas.height * k, 1);
  };
  sprite.userData.set(lines);
  return sprite;
}

// --- Modèles ----------------------------------------------------------------
const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf2f5fa, roughness: 0.35, metalness: 0.25 });
const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c2a44, roughness: 0.2, metalness: 0.6 });
const engineMat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, roughness: 0.3, metalness: 0.7 });

function flatShape(points, depth) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  return g;
}

function makePlane(tailColor) {
  const g = new THREE.Group();
  const tailMat = new THREE.MeshStandardMaterial({ color: tailColor, roughness: 0.4, metalness: 0.2 });
  const add = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m); return m; };
  const Y = 1.7; // hauteur du fuselage (train d'atterrissage)
  add(new THREE.CylinderGeometry(0.62, 0.62, 6.4, 16).rotateZ(Math.PI / 2), bodyMat, 0, Y);
  add(new THREE.SphereGeometry(0.62, 16, 12).scale(1.7, 1, 1), bodyMat, 3.2, Y);
  add(new THREE.ConeGeometry(0.62, 2.0, 16).rotateZ(Math.PI / 2), bodyMat, -4.2, Y + 0.1);
  add(new THREE.BoxGeometry(4.9, 0.16, 1.27), darkMat, 0.3, Y + 0.2);
  add(new THREE.BoxGeometry(0.5, 0.22, 0.9), darkMat, 3.9, Y + 0.28);
  const wing = flatShape([[1.5, 0.55], [-0.8, 4.4], [-1.6, 4.4], [-0.9, 0.55], [-0.9, -0.55], [-1.6, -4.4], [-0.8, -4.4], [1.5, -0.55]], 0.12).rotateX(Math.PI / 2);
  add(wing, bodyMat, 0.2, Y - 0.2);
  const stab = flatShape([[0.5, 0.3], [-0.5, 1.8], [-1.0, 1.8], [-0.6, 0.3], [-0.6, -0.3], [-1.0, -1.8], [-0.5, -1.8], [0.5, -0.3]], 0.1).rotateX(Math.PI / 2);
  add(stab, bodyMat, -3.5, Y + 0.25);
  add(flatShape([[0, 0], [-1.7, 0], [-2.3, 2.1], [-1.5, 2.1]], 0.14), tailMat, -2.7, Y + 0.45, -0.07);
  for (const z of [-1.85, 1.85]) add(new THREE.CylinderGeometry(0.34, 0.4, 1.5, 14).rotateZ(Math.PI / 2), engineMat, 0.9, Y - 0.55, z);
  for (const [x, z] of [[2.6, 0], [-0.3, -0.9], [-0.3, 0.9]]) add(new THREE.CylinderGeometry(0.1, 0.1, Y - 0.6, 6), darkMat, x, (Y - 0.6) / 2, z);
  // Feux de navigation et anticollision.
  const nav = (c, x, y, z) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshBasicMaterial({ color: c })); m.position.set(x, y, z); g.add(m); return m; };
  nav(0xff2020, -1.6, Y - 0.15, -4.4); nav(0x20ff60, -1.6, Y - 0.15, 4.4);
  g.userData.beacon = nav(0xff3030, 0, Y + 0.7, 0);
  return g;
}

function makeBus() {
  const g = new THREE.Group();
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; g.add(m); };
  add(new THREE.BoxGeometry(3.6, 1.1, 1.35), new THREE.MeshStandardMaterial({ color: 0xffc53d, roughness: 0.5 }), 0, 0.85, 0);
  add(new THREE.BoxGeometry(3.3, 0.42, 1.37), darkMat, 0, 1.0, 0);
  add(new THREE.BoxGeometry(3.6, 0.12, 1.35), bodyMat, 0, 1.46, 0);
  const wheel = new THREE.CylinderGeometry(0.28, 0.28, 0.2, 10).rotateX(Math.PI / 2);
  const wm = new THREE.MeshStandardMaterial({ color: 0x111111 });
  for (const x of [-1.2, 1.2]) for (const z of [-0.68, 0.68]) add(wheel, wm, x, 0.3, z);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 6), new THREE.MeshBasicMaterial({ color: 0xfff2c0 }));
  head.position.set(1.82, 0.7, 0); g.add(head);
  return g;
}

function windowTexture(w, h, cols, rows, seed) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2a3140'; ctx.fillRect(0, 0, w, h);
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const cw = w / cols, rh = h / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const lit = rnd();
    ctx.fillStyle = lit > 0.25 ? `hsl(${35 + rnd() * 12}, 90%, ${50 + lit * 25}%)` : '#3a4458';
    ctx.fillRect(i * cw + cw * 0.12, j * rh + rh * 0.18, cw * 0.76, rh * 0.62);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const gr = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gr; ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// --- Déplacement le long d'une suite de points ------------------------------
class Mover {
  constructor(obj, speed) { this.obj = obj; this.speed = speed; this.queue = []; this.wait = 0; this.onDone = null; }
  set(points, onDone = null) {
    this.queue = points.map((p) => ({ ...p, v: new THREE.Vector3(p.x, p.y ?? 0, p.z) }));
    this.wait = 0; this.onDone = onDone;
  }
  get busy() { return this.queue.length > 0 || this.wait > 0; }
  update(dt) {
    if (this.wait > 0) { this.wait -= dt; if (this.wait > 0) return; }
    let budget = dt;
    const pos = this.obj.position;
    while (this.queue.length && budget > 0) {
      const wp = this.queue[0];
      const d = wp.v.clone().sub(pos);
      const dist = d.length();
      const speed = wp.speed ?? this.speed;
      if (Math.hypot(d.x, d.z) > 0.05) {
        const yaw = wp.reverse ? Math.atan2(d.z, -d.x) : Math.atan2(-d.z, d.x);
        this.obj.rotation.y = lerpAngle(this.obj.rotation.y, yaw, Math.min(1, dt * 6));
      }
      if (speed * budget >= dist) {
        pos.copy(wp.v); budget -= dist / speed; this.queue.shift();
        if (wp.wait) { this.wait = wp.wait; break; }
      } else { pos.addScaledVector(d, (speed * budget) / dist); budget = 0; }
    }
    if (!this.busy && this.onDone) { const f = this.onDone; this.onDone = null; f(); }
  }
}

// --- Avion ------------------------------------------------------------------
const TAIL_COLORS = [0xc8102e, 0x1d6fd8, 0x0fa37f, 0x8e44ad, 0xe67e22, 0x16a085, 0xd35400];

class Plane {
  constructor(world, name, gate, index) {
    this.world = world; this.name = name; this.gate = gate ?? null;
    let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    this.group = makePlane(TAIL_COLORS[h % TAIL_COLORS.length]);
    this.mover = new Mover(this.group, 12);
    this.state = 'air';
    this.angle = index * 1.25;
    this.info = { delay: 0, risk: null, level: null };
    this.ring = new THREE.Mesh(new THREE.RingGeometry(4.6, 5.3, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x2ee6a6, transparent: true, opacity: 0.0, depthWrite: false }));
    this.ring.position.y = 0.08;
    this.group.add(this.ring);
    this.label = makeLabel([name]);
    this.label.position.set(0, 4.6, 0);
    this.group.add(this.label);
    world.toggleable.push(this.label);
    world.scene.add(this.group);
    this.placeInAir();
    this.refreshLabel();
  }

  dispose() { this.world.scene.remove(this.group); this.world.releaseHold(this); }

  placeInAir() {
    this.state = 'air';
    this.group.position.copy(this.airPos(this.angle));
  }

  airPos(a) { return new THREE.Vector3(AIR_CENTER.x + AIR_R * Math.cos(a), AIR_CENTER.y + Math.sin(a * 2) * 1.5, AIR_CENTER.z + AIR_R * Math.sin(a)); }

  clearToLand() {
    if (this.state !== 'air' || this.landAt != null) return;
    if (this.world.instant) { this.state = 'ground'; this.snap(); return; }
    // Un atterrissage toutes les 2,2 s : l'avion continue son attente jusqu'à son tour.
    const now = this.world.time;
    this.landAt = Math.max(now, this.world.nextLanding ?? 0);
    this.world.nextLanding = this.landAt + 2.2;
  }

  startLanding() {
    this.landAt = null;
    this.state = 'landing';
    const p = this.group.position;
    this.mover.set([
      { x: Math.max(p.x + 40, 150), y: 28, z: 100, speed: 90 },
      { x: 240, y: 14, z: RUNWAY_Z + 8, speed: 90 },
      { x: 175, y: 2.5, z: RUNWAY_Z, speed: 75 },
      { x: 150, y: 0, z: RUNWAY_Z, speed: 60 },
      { x: 60, y: 0, z: RUNWAY_Z, speed: 45 },
      { x: 45, y: 0, z: RUNWAY_Z, speed: 20 },
    ], () => { this.state = 'ground'; this.plan(); });
  }

  setGate(gate) {
    if (gate === this.gate) return;
    this.gate = gate;
    if (gate) this.world.releaseHold(this);
    this.refreshLabel();
    if (this.state !== 'ground') return;
    if (this.world.instant) this.snap(); else this.plan();
  }

  targetX() { return this.gate ? this.world.gateX(this.gate) : this.world.holdX(this); }

  snap() {
    const x = this.targetX();
    this.mover.set([]);
    if (this.gate) { this.group.position.set(x, 0, STAND_Z); this.group.rotation.y = Math.PI / 2; }
    else { this.group.position.set(x, 0, HOLD_Z); this.group.rotation.y = -Math.PI / 2; }
  }

  plan() {
    const p = this.group.position, pts = [];
    const tx = this.targetX();
    if (p.z > TAXI_Z + 0.5) pts.push({ x: p.x - 10, z: TAXI_Z, speed: 18 });
    else if (p.z < TAXI_Z - 0.5) pts.push({ x: p.x, z: TAXI_Z, reverse: true, speed: 8 });
    pts.push({ x: tx, z: TAXI_Z, speed: 24 });
    pts.push({ x: tx, z: this.gate ? STAND_Z : HOLD_Z, speed: 10 });
    this.mover.set(pts);
  }

  setInfo(info) { Object.assign(this.info, info); this.refreshLabel(); }

  refreshLabel() {
    const { delay, risk, level } = this.info;
    const where = this.gate ?? (this.state === 'air' ? 'en approche' : 'sans porte');
    const l1 = `${this.name}${delay ? `  +${delay} min` : ''}`;
    const l2 = `${where}${risk != null ? ` · risque ${Number(risk).toFixed(2)}` : ''}${level ? ` · ${level}` : ''}`;
    const c = LEVEL_COLORS[level];
    this.label.userData.set([l1, l2], { bg: c ? rgba(c, 0.85) : 'rgba(10,16,30,0.82)', fg: c && level !== 'CRITIQUE' ? '#0b1020' : '#ffffff', sub: c && level !== 'CRITIQUE' ? 'rgba(10,16,32,0.85)' : 'rgba(225,232,250,0.85)' });
    this.ring.material.color.set(c ?? 0x4cc9ff);
  }

  update(dt, t) {
    if (this.state === 'air' && this.landAt != null && this.world.time >= this.landAt) this.startLanding();
    if (this.state === 'air') {
      this.angle += dt * 0.11;
      const a = this.angle;
      this.group.position.copy(this.airPos(a));
      this.group.rotation.y = Math.atan2(-Math.cos(a), -Math.sin(a));
      this.group.rotation.z = 0.18;
    } else {
      this.group.rotation.z *= 0.9;
      this.mover.update(dt);
    }
    const onGround = this.group.position.y < 0.5;
    const crit = this.info.level === 'CRITIQUE';
    this.ring.visible = onGround && !!this.info.level;
    this.ring.material.opacity = crit ? 0.45 + 0.4 * Math.sin(t * 6) : 0.5;
    this.group.userData.beacon.visible = Math.sin(t * 8 + this.angle) > 0.6;
  }
}

// --- Monde -------------------------------------------------------------------
export class World {
  constructor(canvas, cfg) {
    this.cfg = cfg;
    this.instant = false;
    this.time = 0;  // secondes d'animation écoulées (cadence des atterrissages)
    this.toggleable = [];
    this.planes = new Map();
    this.holds = [];
    this.followName = null;
    this.onArrive = null;
    this.onFrame = null;

    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x16203a, 380, 1100);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.5, 5000);
    this.camera.position.set(0, 165, 178);
    this.camera.layers.enable(1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(8, 0, 2);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 700;
    this.controls.addEventListener('start', () => { this.followName = null; this.tween = null; this.cineStop(); });

    this.buildSky();
    this.buildGround();
    this.buildTerminal();
    this.buildTower();
    this.buildSecurity();
    this.buildHall();
    this.buildBuses();
    this.buildSystemLayer();
    this.reset();

    this.clock = new THREE.Clock();
    addEventListener('resize', () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  gateX(g) { return (this.cfg.gate_positions_m[g] ?? 0) * S + X0; }

  // --- Construction ---------------------------------------------------------
  buildSky() {
    const sky = new THREE.Mesh(new THREE.SphereGeometry(2500, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x02040c) }, mid: { value: new THREE.Color(0x0d1a3a) }, horizon: { value: new THREE.Color(0x3b2c4a) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; varying vec3 vP; void main(){ float h = normalize(vP).y; vec3 c = mix(mid, top, smoothstep(0.05, 0.6, h)); c = mix(horizon, c, smoothstep(-0.02, 0.12, h)); gl_FragColor = vec4(c, 1.0); }',
    }));
    this.scene.add(sky);
    const n = 900, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * Math.PI * 2, v = 0.08 + Math.random() * 0.9;
      pos.set([Math.cos(u) * Math.sqrt(1 - v * v) * 2200, v * 2200, Math.sin(u) * Math.sqrt(1 - v * v) * 2200], i * 3);
    }
    const stars = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)),
      new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8 }));
    this.scene.add(stars);

    this.scene.add(new THREE.HemisphereLight(0x9fb8ff, 0x20202a, 0.9));
    const sun = new THREE.DirectionalLight(0xffd9b0, 1.7);
    sun.position.set(-90, 230, 45);  // haut : l'ombre du terminal ne couvre pas la sûreté
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -200, right: 200, top: 120, bottom: -120, near: 10, far: 600 });
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);
    this.scene.add(new THREE.AmbientLight(0x404a66, 0.5));
  }

  buildGround() {
    const plane = (w, d, color, x, z, y = 0, opts = {}) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color, roughness: 0.95, ...opts }));
      m.position.set(x, y, z); m.receiveShadow = true; this.scene.add(m); return m;
    };
    plane(3000, 3000, 0x13201a, 0, 0, -0.02);
    plane(370, 78, 0x2a2f38, 0, 35, 0.0);              // aire de trafic
    plane(370, 72, 0x252930, 0, -52, 0.0);             // côté ville
    plane(370, 11, 0x1a1d22, 0, RUNWAY_Z, 0.02);       // piste
    plane(370, 5.5, 0x22262d, 0, TAXI_Z, 0.02);        // voie de circulation
    plane(370, 0.25, 0xffc400, 0, TAXI_Z, 0.04, { emissive: 0x664e00 });
    plane(370, 3.6, 0x363c47, 0, ROAD_Z, 0.025);       // route de service
    plane(6, 8, 0x3a4150, -50, -18, 0.03);             // passerelle sûreté -> terminal

    // Marquages de piste.
    const white = new THREE.MeshBasicMaterial({ color: 0xdfe6f0 });
    const dash = new THREE.InstancedMesh(new THREE.BoxGeometry(4, 0.02, 0.3), white, 34);
    for (let i = 0; i < 34; i++) dash.setMatrixAt(i, new THREE.Matrix4().makeTranslation(-165 + i * 10, 0.05, RUNWAY_Z));
    this.scene.add(dash);
    const stripes = new THREE.InstancedMesh(new THREE.BoxGeometry(5, 0.02, 0.5), white, 16);
    for (let i = 0; i < 16; i++) stripes.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i < 8 ? -178 : 178, 0.05, RUNWAY_Z - 4 + (i % 8) * 1.15));
    this.scene.add(stripes);

    // Feux de bord de piste, de voie de circulation et rampe d'approche.
    const lights = (color, pts, r = 0.28) => {
      const m = new THREE.InstancedMesh(new THREE.SphereGeometry(r, 6, 4), new THREE.MeshBasicMaterial({ color }), pts.length);
      pts.forEach((p, i) => m.setMatrixAt(i, new THREE.Matrix4().makeTranslation(...p)));
      this.scene.add(m);
    };
    const edge = [], taxi = [];
    for (let x = -180; x <= 180; x += 10) { edge.push([x, 0.25, RUNWAY_Z - 5.6], [x, 0.25, RUNWAY_Z + 5.6]); }
    for (let x = -180; x <= 180; x += 12) { taxi.push([x, 0.2, TAXI_Z - 3], [x, 0.2, TAXI_Z + 3]); }
    lights(0xfff4d6, edge); lights(0x3b7bff, taxi, 0.22);
    this.approach = [];
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      m.position.set(190 + i * 7, 0.4, RUNWAY_Z); this.scene.add(m); this.approach.push(m);
    }

    // Lignes d'entrée de poste et postes de stationnement.
    this.gatePads = {};
    const allGates = ['G03', ...this.cfg.gates];
    for (const g of allGates) {
      const x = this.gateX(g);
      plane(0.25, TAXI_Z - STAND_Z, 0xffc400, x, (TAXI_Z + STAND_Z) / 2, 0.04, { emissive: 0x4a3800 });
      const pad = plane(11, 12, 0x2ee6a6, x, STAND_Z, 0.03, { transparent: true, opacity: 0.16, emissive: 0x2ee6a6, emissiveIntensity: 0.5 });
      const barrier = new THREE.Mesh(new THREE.BoxGeometry(10, 0.8, 0.4), new THREE.MeshStandardMaterial({ color: 0xff2d40, emissive: 0xff1030, emissiveIntensity: 0.8 }));
      barrier.position.set(x, 0.6, STAND_Z + 6.5); barrier.visible = false; this.scene.add(barrier);
      const sign = makeLabel([g], { size: 40, height: 2.6, bg: 'rgba(15,22,40,0.9)', fg: '#ffd166' });
      sign.position.set(x, 11, 0.5); this.scene.add(sign);
      this.gatePads[g] = { pad, barrier, sign, state: 'free' };
    }

    // Mâts d'éclairage de l'aire de trafic.
    for (let x = -160; x <= 160; x += 40) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 14, 6), engineMat);
      pole.position.set(x, 7, 26); pole.castShadow = true; this.scene.add(pole);
      const head = new THREE.Mesh(new THREE.BoxGeometry(2, 0.5, 1), new THREE.MeshBasicMaterial({ color: 0xfff1cc }));
      head.position.set(x, 14.2, 26); this.scene.add(head);
    }
  }

  buildTerminal() {
    const front = windowTexture(2048, 128, 170, 3, 7), back = windowTexture(2048, 128, 170, 3, 11);
    const wall = new THREE.MeshStandardMaterial({ color: 0x8792a6, roughness: 0.6 });
    const glass = (t) => new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.85, roughness: 0.2, metalness: 0.4 });
    const term = new THREE.Mesh(new THREE.BoxGeometry(272, 9, 14), [wall, wall, wall, wall, glass(front), glass(back)]);
    term.position.set(0, 4.5, -7); term.castShadow = term.receiveShadow = true;
    this.scene.add(term);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(278, 0.9, 17), new THREE.MeshStandardMaterial({ color: 0xa9b3c4, roughness: 0.4, metalness: 0.5 }));
    roof.position.set(0, 9.4, -7); roof.castShadow = true; this.scene.add(roof);
    const title = makeLabel(['Terminal'], { size: 40, height: 3, bg: 'rgba(10,16,30,0.6)' });
    title.position.set(-95, 11, -8); this.scene.add(title);

    // Passerelles télescopiques.
    const bridgeMat = new THREE.MeshStandardMaterial({ color: 0xc9d1dd, roughness: 0.5, metalness: 0.3 });
    for (const g of ['G03', ...this.cfg.gates]) {
      const x = this.gateX(g);
      const b = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.4, 4.4), bridgeMat);
      b.position.set(x - 0.7, 3.1, 2.2); b.castShadow = true; this.scene.add(b);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 2.4, 6), darkMat);
      leg.position.set(x - 0.7, 1.2, 3.6); this.scene.add(leg);
    }

    // Avion de correspondance à G03.
    const dep = makePlane(0x4cc9ff);
    dep.position.set(this.gateX('G03'), 0, STAND_Z); dep.rotation.y = Math.PI / 2;
    this.scene.add(dep);
    const lab = makeLabel(['Vol de correspondance', 'porte G03'], { bg: 'rgba(30,90,160,0.85)' });
    lab.position.set(this.gateX('G03'), 4.4, STAND_Z); this.scene.add(lab);
    this.toggleable.push(lab);
    this.departure = dep;
  }

  buildTower() {
    const x = -158, z = -26;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 2.6, 26, 16), new THREE.MeshStandardMaterial({ color: 0xb4bdcc, roughness: 0.5 }));
    shaft.position.set(x, 13, z); shaft.castShadow = true; this.scene.add(shaft);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 3.4, 3.4, 16), new THREE.MeshStandardMaterial({ color: 0x113355, emissive: 0x3fb8ff, emissiveIntensity: 0.7, metalness: 0.6, roughness: 0.15 }));
    cab.position.set(x, 27.7, z); this.scene.add(cab);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.8, 0.6, 16), new THREE.MeshStandardMaterial({ color: 0xdde3ec }));
    cap.position.set(x, 29.7, z); this.scene.add(cap);
    this.towerLight = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff2020 }));
    this.towerLight.position.set(x, 32.5, z); this.scene.add(this.towerLight);
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.6, 4), darkMat);
    ant.position.set(x, 31.2, z); this.scene.add(ant);
    const lab = makeLabel(['Tour de contrôle'], { size: 30 });
    lab.position.set(x, 34, z); this.scene.add(lab);
    this.towerPos = new THREE.Vector3(x, 28, z);
  }

  buildSecurity() {
    const cx = -50, cz = -36;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(66, 30).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3c4456, roughness: 0.8 }));
    floor.position.set(cx, 0.04, cz); floor.receiveShadow = true; this.scene.add(floor);
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x7fc8ff, transparent: true, opacity: 0.18, roughness: 0.1 });
    for (const [w, d, x, z] of [[66, 0.3, cx, cz - 15], [66, 0.3, cx, cz + 15], [0.3, 30, cx - 33, cz]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 2.2, d), wallMat); m.position.set(x, 1.1, z); this.scene.add(m);
    }
    // Rangées de la file (serpentin).
    const post = new THREE.MeshStandardMaterial({ color: 0x9aa3b5 });
    for (let r = 0; r < 7; r++) {
      const z = -27.8 - r * 2.6, open = r % 2 === 0 ? -1 : 1;
      const len = 38, x = -26 - 19.2 + (open * -2.5);
      const tape = new THREE.Mesh(new THREE.BoxGeometry(len, 0.1, 0.08), new THREE.MeshBasicMaterial({ color: 0x3b7bff }));
      tape.position.set(x, 0.9, z); this.scene.add(tape);
      for (const px of [x - len / 2, x + len / 2]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.9, 6), post); p.position.set(px, 0.45, z); this.scene.add(p); }
    }
    // Postes d'inspection.
    this.lanes = [];
    for (const [i, z] of [-28, -34, -40].entries()) {
      const g = new THREE.Group(); g.position.set(-21, 0, z);
      const frame = new THREE.MeshStandardMaterial({ color: 0xd8dee9, metalness: 0.4 });
      for (const dz of [-1.1, 1.1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.6, 0.3), frame); p.position.set(0, 1.3, dz); g.add(p); }
      const top = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.35, 2.6), frame); top.position.y = 2.65; g.add(top);
      const belt = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.9, 1.1), new THREE.MeshStandardMaterial({ color: 0x4a5266 })); belt.position.set(2.8, 0.45, 1.9); g.add(belt);
      const light = new THREE.Mesh(new THREE.SphereGeometry(0.4, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3040 }));
      light.position.y = 3.2; g.add(light);
      this.scene.add(g);
      this.lanes.push({ group: g, light, z, open: false, index: i });
    }
    // Passagers en file (instanciés).
    this.queueSlots = [];
    for (let i = 0; i < 200; i++) {
      const r = Math.floor(i / 25), c = i % 25;
      const x = r % 2 === 0 ? -26 - c * 1.6 : -26 - (24 - c) * 1.6;
      this.queueSlots.push(new THREE.Vector3(x, 0.85, -26.5 - r * 2.6));
    }
    const pax = new THREE.CapsuleGeometry(0.42, 0.8, 3, 8);
    const paxMat = new THREE.MeshLambertMaterial({ emissive: 0x3a3a3a });
    this.queueMesh = new THREE.InstancedMesh(pax, paxMat, 200);
    this.walkMesh = new THREE.InstancedMesh(pax, paxMat, 400);
    // Le nombre d'instances change sans cesse : la sphère englobante calculée au premier
    // affichage (file vide) faisait disparaître les passagers hors de la vue générale.
    this.queueMesh.frustumCulled = this.walkMesh.frustumCulled = false;
    const palette = [0xe76f51, 0x2a9d8f, 0xe9c46a, 0x8ab4f8, 0xf4a261, 0xc77dff, 0xffffff, 0x90be6d];
    const col = new THREE.Color();
    for (let i = 0; i < 400; i++) {
      col.set(palette[(i * 7) % palette.length]);
      if (i < 200) { this.queueMesh.setColorAt(i, col); this.queueMesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(this.queueSlots[i])); }
      this.walkMesh.setColorAt(i, col);
    }
    this.queueMesh.castShadow = this.walkMesh.castShadow = true;
    this.walkMesh.count = 0;
    this.scene.add(this.queueMesh, this.walkMesh);
    this.walkers = [];
    this.queueLabel = makeLabel(['Contrôle de sûreté']);
    this.queueLabel.position.set(cx, 4, cz - 14);
    this.scene.add(this.queueLabel);
  }

  // Hall des arrivées (côté ville) : tableau d'affichage des vols, lu par le film.
  buildHall() {
    const cx = 6, cz = -33;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 24).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x454d60, roughness: 0.7 }));
    floor.position.set(cx, 0.05, cz); floor.receiveShadow = true; this.scene.add(floor);
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x7fc8ff, transparent: true, opacity: 0.16, roughness: 0.1 });
    for (const x of [cx - 20, cx + 20]) { const w = new THREE.Mesh(new THREE.BoxGeometry(0.3, 5, 24), wallMat); w.position.set(x, 2.5, cz); this.scene.add(w); }

    const frame = new THREE.Mesh(new THREE.BoxGeometry(27.6, 14.4, 0.8), darkMat);
    frame.position.set(cx, 10, -23.4); frame.castShadow = true; this.scene.add(frame);
    for (const x of [cx - 9, cx + 9]) { const p = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 3, 8), engineMat); p.position.set(x, 1.5, -23.4); this.scene.add(p); }
    const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 800;
    const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(26.4, 13.2), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    screen.rotation.y = Math.PI; screen.position.set(cx, 10, -23.85); this.scene.add(screen);
    this.board = { ctx: canvas.getContext('2d'), tex, rows: [], clock: '', dirty: true, phase: -1, flashing: false };

    // Voyageurs qui regardent le tableau.
    const pax = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.42, 0.8, 3, 8), new THREE.MeshLambertMaterial({ emissive: 0x3a3a3a }), 22);
    const palette = [0xe76f51, 0x2a9d8f, 0xe9c46a, 0x8ab4f8, 0xf4a261, 0xc77dff, 0xffffff, 0x90be6d];
    let s = 3; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 22; i++) {
      pax.setMatrixAt(i, new THREE.Matrix4().makeTranslation(cx - 16 + rnd() * 32, 0.85, -29 - rnd() * 12));
      pax.setColorAt(i, new THREE.Color(palette[i % palette.length]));
    }
    pax.castShadow = true; this.scene.add(pax);
    const lab = makeLabel(['Hall des arrivées'], { size: 28, height: 1.8 });
    lab.position.set(cx, 18, -23.4); this.scene.add(lab); this.toggleable.push(lab);
  }

  /** Lignes du tableau : {flight, gate, gateBad, delay, conn, risk, level, status, color, flashUntil}. */
  setBoard(rows, clock) {
    this.board.rows = rows;
    if (clock != null) this.board.clock = clock;
    this.board.dirty = true;
  }

  drawBoard(now) {
    const b = this.board, ctx = b.ctx, W = 1600;
    const blinkOn = Math.floor(now / 400) % 2 === 0;
    ctx.fillStyle = '#04060a'; ctx.fillRect(0, 0, W, 800);
    ctx.fillStyle = '#0c1d3d'; ctx.fillRect(0, 0, W, 120);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffd166'; ctx.font = '700 64px "Segoe UI", sans-serif'; ctx.fillText('ARRIVÉES', 40, 62);
    ctx.fillStyle = '#8fb3ff'; ctx.font = '500 30px "Segoe UI", sans-serif'; ctx.fillText('Arrivals · correspondances', 380, 66);
    ctx.textAlign = 'right'; ctx.fillStyle = '#ffd166'; ctx.font = '700 64px Consolas, monospace'; ctx.fillText(b.clock || '--:--', W - 40, 62);
    ctx.textAlign = 'left';
    const cols = [40, 250, 430, 640, 930, 1120];
    ctx.fillStyle = '#6f7f9f'; ctx.font = '600 28px "Segoe UI", sans-serif';
    ['VOL', 'PORTE', 'RETARD', 'CORRESP.', 'RISQUE IA', 'STATUT'].forEach((h, i) => ctx.fillText(h, cols[i], 162));
    b.rows.slice(0, 5).forEach((r, i) => {
      const y = 200 + i * 120, mid = y + 54;
      ctx.fillStyle = r.flashUntil > now && blinkOn ? 'rgba(255,176,32,0.3)' : i % 2 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.06)';
      ctx.fillRect(20, y, W - 40, 108);
      ctx.font = '700 50px Consolas, monospace';
      ctx.fillStyle = '#ffc53d'; ctx.fillText(r.flight, cols[0], mid);
      ctx.fillStyle = r.gateBad ? '#ff5a6e' : '#ffc53d'; ctx.fillText(r.gate, cols[1], mid);
      ctx.fillStyle = r.delay ? '#ffb020' : '#ffc53d'; ctx.fillText(r.delay ? `+${r.delay}` : '—', cols[2], mid);
      ctx.font = '600 40px Consolas, monospace'; ctx.fillStyle = '#c9d6f5'; ctx.fillText(r.conn, cols[3], mid);
      if (r.risk != null) {
        const c = hex(LEVEL_COLORS[r.level] ?? 0x7d8aa8);
        ctx.fillStyle = 'rgba(255,255,255,0.1)'; ctx.fillRect(cols[4], mid - 7, 70, 14);
        ctx.fillStyle = c; ctx.fillRect(cols[4], mid - 7, 70 * Math.min(1, r.risk), 14);
        ctx.font = '700 40px Consolas, monospace'; ctx.fillText(Number(r.risk).toFixed(2), cols[4] + 82, mid);
      } else { ctx.fillStyle = '#56627c'; ctx.font = '700 40px Consolas, monospace'; ctx.fillText('—', cols[4], mid); }
      // Statut : pastille colorée, police réduite si le texte est long.
      let size = 32; ctx.font = `800 ${size}px "Segoe UI", sans-serif`;
      while (ctx.measureText(r.status).width > 410 && size > 20) ctx.font = `800 ${--size}px "Segoe UI", sans-serif`;
      ctx.fillStyle = hex(r.color); ctx.beginPath(); ctx.roundRect(cols[5] - 12, mid - 34, Math.min(450, ctx.measureText(r.status).width + 24), 68, 10); ctx.fill();
      ctx.fillStyle = r.color === LEVEL_COLORS.CRITIQUE ? '#ffffff' : '#081018'; ctx.fillText(r.status, cols[5], mid + 1);
    });
    b.tex.needsUpdate = true;
  }

  buildBuses() {
    this.buses = [];
    for (let i = 0; i < this.cfg.n_buses; i++) {
      const g = makeBus();
      this.scene.add(g);
      const label = makeLabel([`Bus ${i + 1}`], { size: 28, height: 1.3, bg: 'rgba(255,197,61,0.9)', fg: '#1a1400' });
      label.position.set(0, 2.2, 0); label.visible = false; g.add(label);
      this.buses.push({ group: g, mover: new Mover(g, 14), label, busy: false, home: new THREE.Vector3(-100 + i * 4.2, 0, DEPOT_Z) });
    }
    const lab = makeLabel(['Dépôt de bus'], { size: 26, height: 1.4 });
    lab.position.set(-100 + 2 * 4.2, 3.2, DEPOT_Z + 2); this.scene.add(lab);
  }

  buildSystemLayer() {
    this.nodes = {};
    const layer = new THREE.Group();
    this.scene.add(layer);
    const grid = new THREE.GridHelper(240, 48, 0x2a6bff, 0x1a3a7a);
    grid.position.set(0, 46, -80); grid.scale.set(1, 1, 0.33);
    grid.material.transparent = true; grid.material.opacity = 0.22; grid.material.depthWrite = false;
    layer.add(grid);
    const title = makeLabel(['Système distribué', '4 processus · messages JSON sur TCP'], { size: 32, height: 2.6, bg: 'rgba(20,40,90,0.7)' });
    title.position.set(0, 70, -100); layer.add(title);

    const glow = glowTexture();
    this.glowTex = glow;
    for (const [name, info] of Object.entries(NODE_INFO)) {
      const pos = new THREE.Vector3(...info.pos);
      const g = new THREE.Group(); g.position.copy(pos); layer.add(g);
      const small = name === 'injector';
      const k = small ? 0.6 : 1;
      const base = new THREE.Mesh(new THREE.CylinderGeometry(7 * k, 7.5 * k, 0.8, 6), new THREE.MeshStandardMaterial({ color: 0x0f1a30, emissive: info.color, emissiveIntensity: 0.25, metalness: 0.6, roughness: 0.3 }));
      base.position.y = -4 * k; g.add(base);
      const core = new THREE.Mesh(new THREE.IcosahedronGeometry(2.6 * k, 0), new THREE.MeshStandardMaterial({ color: info.color, emissive: info.color, emissiveIntensity: 1.2, flatShading: true }));
      g.add(core);
      const shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(4.2 * k, 1)), new THREE.LineBasicMaterial({ color: info.color, transparent: true, opacity: 0.35 }));
      g.add(shell);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: info.color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
      halo.scale.setScalar(16 * k); g.add(halo);
      const tasks = (this.cfg.tasks || []).filter((t) => t.node === name).map((t) => t.id).join(' ');
      const port = this.cfg.ports[name];
      const lines = [info.title, [port ? `port ${port}` : 'professeur', tasks].filter(Boolean).join(' · ')];
      const label = makeLabel(lines, { size: 32, height: 2.3, border: hex(info.color) });
      label.position.set(0, 6 * k, 0); g.add(label);
      this.nodes[name] = { group: g, core, shell, halo, base, label, info, pos, pulse: 0, up: name === 'injector', lines };
      this.setNodeUp(name, name === 'injector');
    }

    // Liens permanents entre nœuds qui communiquent.
    const pairs = [['injector', 'flight'], ['injector', 'passenger'], ['flight', 'ai'], ['ai', 'decision'], ['decision', 'flight'], ['decision', 'passenger'], ['passenger', 'flight']];
    for (const [a, b] of pairs) {
      const curve = this.arc(a, b, 0);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(40)), new THREE.LineBasicMaterial({ color: 0x5a8cff, transparent: true, opacity: 0.18 }));
      layer.add(line);
    }
    // Faisceaux vers le domaine physique de chaque nœud.
    const beam = (from, to, color) => {
      const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
      const l = new THREE.Line(geo, new THREE.LineDashedMaterial({ color, dashSize: 1.5, gapSize: 1.2, transparent: true, opacity: 0.35 }));
      l.computeLineDistances(); layer.add(l);
    };
    beam(this.nodes.flight.pos, new THREE.Vector3(30, 10, -1), NODE_INFO.flight.color);
    beam(this.nodes.passenger.pos, new THREE.Vector3(-50, 3, -36), NODE_INFO.passenger.color);
    beam(this.nodes.ai.pos, this.towerPos, NODE_INFO.ai.color);
    beam(this.nodes.decision.pos, this.towerPos, NODE_INFO.decision.color);

    this.particles = [];
    this.particleGeo = new THREE.SphereGeometry(1.1, 12, 8);
  }

  arc(a, b, jitter) {
    const p0 = this.nodes[a]?.pos ?? new THREE.Vector3(...NODE_INFO[a].pos);
    const p2 = this.nodes[b]?.pos ?? new THREE.Vector3(...NODE_INFO[b].pos);
    const mid = p0.clone().add(p2).multiplyScalar(0.5);
    mid.y += 9 + p0.distanceTo(p2) * 0.12 + jitter;
    return new THREE.QuadraticBezierCurve3(p0, mid, p2);
  }

  // --- API appelée par app.js -----------------------------------------------
  reset() {
    for (const p of this.planes.values()) p.dispose();
    this.planes.clear();
    this.holds = [];
    this.nextLanding = 0;
    Object.entries(this.cfg.flights).forEach(([name, f], i) => this.ensurePlane(name, f.gate, i));
    for (const g of Object.keys(this.gatePads)) this.setGateState(g, g === 'G03' ? 'busy' : 'free');
    for (const f of Object.values(this.cfg.flights)) if (f.gate) this.setGateState(f.gate, 'busy');
    for (const b of this.buses) { b.mover.set([]); b.busy = false; b.label.visible = false; b.group.position.copy(b.home); b.group.rotation.y = Math.PI / 2; }
    for (const p of this.particles) p.mesh.visible = false;
    this.particles.forEach((p) => (p.active = false));
    this.walkers = [];
    this.lanes.forEach((l, i) => this.setLane(i, i === 0));
    this.queue = { shown: 0, target: 0, wait: null, lanes: 1 };
    this.setQueue(0, null);
  }

  ensurePlane(name, gate = null, index = null) {
    let p = this.planes.get(name);
    if (!p) { p = new Plane(this, name, gate, index ?? this.planes.size); this.planes.set(name, p); p.label.visible = this.labelsOn !== false; }
    return p;
  }

  holdX(plane) {
    let i = this.holds.indexOf(plane);
    if (i < 0) { i = this.holds.indexOf(null); if (i < 0) i = this.holds.length; this.holds[i] = plane; }
    return 150 - i * 13;
  }
  releaseHold(plane) { const i = this.holds.indexOf(plane); if (i >= 0) this.holds[i] = null; }

  setGateState(g, state) {
    const pad = this.gatePads[g];
    if (!pad) return;
    pad.state = state;
    const c = state === 'down' ? 0xff2d40 : state === 'busy' ? 0x4cc9ff : 0x2ee6a6;
    pad.pad.material.color.set(c); pad.pad.material.emissive.set(c);
    pad.barrier.visible = state === 'down';
    pad.sign.userData.set([state === 'down' ? `${g} · HS` : g], { size: 40, height: 2.6, bg: state === 'down' ? 'rgba(200,20,40,0.92)' : 'rgba(15,22,40,0.9)', fg: state === 'down' ? '#ffffff' : '#ffd166' });
  }

  setLane(i, open) {
    const l = this.lanes[i]; if (!l) return;
    l.open = open; l.light.material.color.set(open ? 0x2ee6a6 : 0xff3040);
  }
  openLane() {
    const l = this.lanes.find((x) => !x.open);
    if (l) { this.setLane(l.index, true); this.queue.lanes = this.lanes.filter((x) => x.open).length; }
  }

  setQueue(len, wait) {
    this.queue.target = Math.max(0, len);
    this.queue.wait = wait;
    if (this.instant) this.queue.shown = this.queue.target;
    this.refreshQueueLabel();
  }
  refreshQueueLabel() {
    const n = Math.round(this.queue.target), over = n > this.cfg.security_threshold;
    const lines = ['Contrôle de sûreté', `file : ${n} pers.${this.queue.wait != null ? ` · attente ${this.queue.wait} min` : ''} · ${this.queue.lanes} poste(s) ouvert(s)`];
    this.queueLabel.userData.set(lines, { bg: over ? 'rgba(200,20,45,0.9)' : 'rgba(10,16,30,0.82)', size: 34, height: 2.2 });
  }

  dispatchBuses(fromGate, toGate, n) {
    const free = this.buses.filter((b) => !b.busy).slice(0, n);
    const gx = this.gateX(fromGate), tx = this.gateX(toGate);
    free.forEach((b, k) => {
      b.busy = true; b.label.visible = this.labelsOn !== false;
      const sx = gx + 6, dx = tx + 6, sz = 13 - k * 3.6;
      const pts = [
        { x: b.home.x, z: ROAD_Z }, { x: sx, z: ROAD_Z }, { x: sx, z: sz, wait: 1.4 },
        { x: sx, z: ROAD_Z }, { x: dx, z: ROAD_Z }, { x: dx, z: sz, wait: 1.4 },
        { x: dx, z: ROAD_Z }, { x: b.home.x, z: ROAD_Z }, { x: b.home.x, z: DEPOT_Z },
      ];
      if (this.instant) { b.busy = false; b.label.visible = false; return; }
      b.mover.set(pts, () => { b.busy = false; b.label.visible = false; this.onBusChange?.(); });
      b.mover.wait = k * 0.7;  // départs échelonnés
    });
    this.onBusChange?.();
    return free.length;
  }
  busesInUse() { return this.buses.filter((b) => b.busy).length; }

  walk(path, delay = 0, speed = 6) {
    if (this.instant || this.walkers.length >= 400) return;
    this.walkers.push({ path: path.map((p) => new THREE.Vector3(p[0], 0.75, p[1])), seg: 0, pos: new THREE.Vector3(path[0][0], 0.75, path[0][1]), delay, speed });
  }
  fastTrack(fromGate, toGate, n) {
    const gx = this.gateX(fromGate), tx = this.gateX(toGate);
    for (let i = 0; i < Math.min(n, 30); i++) {
      const off = (i % 3) * 0.6;
      this.walk([[gx - 0.7, 5], [gx - 0.7, 1.6 + off], [tx - 0.7, 1.6 + off], [tx - 0.7, 5]], i * 0.18, 9);
    }
  }

  setNodeUp(name, up) {
    const n = this.nodes[name]; if (!n) return;
    n.up = up;
    const c = up ? n.info.color : 0x555b66;
    n.core.material.color.set(c); n.core.material.emissive.set(up ? n.info.color : 0x111111);
    n.shell.material.color.set(c); n.halo.material.opacity = up ? 0.5 : 0.05;
    n.label.userData.set([n.lines[0], up ? n.lines[1] : `${n.lines[1]} · ARRÊTÉ`], { size: 32, height: 2.3, border: up ? hex(n.info.color) : '#ff3b5c', bg: up ? 'rgba(10,16,30,0.82)' : 'rgba(60,10,20,0.85)' });
  }
  pulseNode(name, amount = 1) { const n = this.nodes[name]; if (n) n.pulse = Math.min(1.5, n.pulse + amount); }

  sendParticle(src, dst, type, durMs = 700) {
    if (this.instant || !NODE_INFO[src] || !NODE_INFO[dst]) return;
    let p = this.particles.find((x) => !x.active);
    if (!p) {
      if (this.particles.length > 400) return;
      const mesh = new THREE.Mesh(this.particleGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      glow.scale.setScalar(4); mesh.add(glow);
      this.scene.add(mesh);
      p = { mesh, glow }; this.particles.push(p);
    }
    const color = MSG_COLORS[type] ?? 0xffffff;
    p.mesh.material.color.set(color); p.glow.material.color.set(color);
    p.curve = this.arc(src, dst, (Math.random() - 0.5) * 5);
    p.t = 0; p.dur = Math.max(0.15, durMs / 1000); p.dst = dst; p.type = type; p.active = true;
    p.mesh.visible = true; p.mesh.position.copy(p.curve.v0);
    this.pulseNode(src, 0.35);
  }

  setLabelsVisible(on) {
    this.labelsOn = on;
    for (const l of this.toggleable) l.visible = on;
    for (const b of this.buses) b.label.visible = on && b.busy;
  }

  // --- Caméra « film » : plans enchaînés par des mouvements continus ----------
  /** Démarre un plan : la caméra rejoint le plan en ``dur`` secondes, puis le suit. */
  shot(name, dur = 2.6) {
    const spec = this.shotSpec(name); if (!spec) return;
    this.tween = null; this.followName = null;
    // prevNoLabels : en quittant le tableau, les étiquettes restent masquées le temps de s'en
    // éloigner (elles sont dessinées par-dessus tout et traverseraient l'écran du tableau).
    this.cam = { spec, dur, t: 0, age: 0, from: [this.camera.position.clone(), this.controls.target.clone()], sp: null, st: null, prevNoLabels: !!this.cam?.spec.noLabels };
  }
  cineStop() { this.cam = null; this.camera.layers.enable(1); }

  shotSpec(name) {
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const [kind, arg] = name.split(':');
    switch (kind) {
      case 'intro': return { pos: (a) => { const k = 0.35 + a * 0.05; return V(Math.sin(k) * 235, 105, Math.cos(k) * 235); }, target: () => V(10, 0, 0) };
      case 'finale': return { pos: (a) => { const k = 0.15 + a * 0.035; return V(Math.sin(k) * 250, 140, Math.cos(k) * 250); }, target: () => V(0, 8, -10) };
      case 'overview': return { pos: V(0, 150, 170), target: V(8, 0, 2), drift: V(-1.5, 0, 0) };
      case 'board': return { pos: V(6, 8.5, -52), target: V(6, 9.8, -24), drift: V(0, 0, 0.55), noLabels: true };
      case 'system': return { pos: V(0, 94, 36), target: V(0, 54, -80), drift: V(0.5, 0, 0) };
      case 'security': return { pos: V(-14, 34, 2), target: V(-40, 0, -33), drift: V(-0.4, 0, 0) };
      case 'gate': { const x = this.gateX(arg); return { pos: V(x + 30, 26, 66), target: V(x + 18, 1, 14), drift: V(0.5, 0, 0) }; }
      case 'follow': return { pos: () => this.planePos(arg).add(V(30, 20, 44)), target: () => this.planePos(arg) };
      case 'buses': return { pos: () => this.busFocus().add(V(4, 34, 46)), target: () => this.busFocus() };
    }
    return null;
  }
  planePos(name) { return (this.planes.get(name)?.group.position ?? new THREE.Vector3()).clone(); }
  busFocus() {
    const busy = this.buses.filter((b) => b.busy);
    if (!busy.length) return new THREE.Vector3(this.gateX('G03'), 0, 14);
    return busy.reduce((acc, b) => acc.add(b.group.position), new THREE.Vector3()).multiplyScalar(1 / busy.length);
  }

  stepCine(dt) {
    const c = this.cam, s = c.spec;
    c.age += dt; c.t = Math.min(1, c.t + dt / c.dur);
    const P = typeof s.pos === 'function' ? s.pos(c.age) : s.pos.clone().addScaledVector(s.drift ?? new THREE.Vector3(), c.age);
    const T = typeof s.target === 'function' ? s.target(c.age) : s.target.clone();
    // Lissage : une cible mobile (avion, bus) ne donne pas d'à-coups.
    c.sp = c.sp ? c.sp.lerp(P, Math.min(1, dt * 2.5)) : P;
    c.st = c.st ? c.st.lerp(T, Math.min(1, dt * 2.5)) : T;
    const e = c.t < 0.5 ? 4 * c.t ** 3 : 1 - (-2 * c.t + 2) ** 3 / 2;
    this.camera.position.lerpVectors(c.from[0], c.sp, e);
    // Trajectoire en arc : la caméra passe au-dessus des bâtiments entre deux plans.
    this.camera.position.y += Math.sin(Math.PI * e) * Math.min(45, c.from[0].distanceTo(c.sp) * 0.18);
    this.controls.target.lerpVectors(c.from[1], c.st, e);
    if ((s.noLabels && c.t > 0.55) || (c.prevNoLabels && c.t < 0.5)) this.camera.layers.disable(1); else this.camera.layers.enable(1);
  }

  setView(name, instant = false) {
    this.followName = null;
    this.cineStop();
    const views = {
      overview: [[0, 165, 178], [8, 0, 2]],
      gates: [[50, 36, 72], [30, 2, 6]],
      system: [[0, 96, 40], [0, 52, -80]],
      security: [[-12, 52, 6], [-46, 0, -36]],
    };
    if (name === 'follow') { this.followName = 'TU701'; return; }
    const v = views[name]; if (!v) return;
    if (instant) { this.camera.position.set(...v[0]); this.controls.target.set(...v[1]); return; }
    this.tween = { t: 0, from: [this.camera.position.clone(), this.controls.target.clone()], to: [new THREE.Vector3(...v[0]), new THREE.Vector3(...v[1])] };
  }

  // --- Boucle -----------------------------------------------------------------
  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  frame() {
    // Une erreur ne doit jamais figer l'affichage pendant la démo : on la signale une
    // fois et on continue à dessiner.
    try { this.step(); } catch (e) { if (!this.failed) console.error(e); this.failed = true; }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  step() {
    const dt = Math.min(this.clock.getDelta(), 0.25), t = this.clock.elapsedTime;
    this.time += dt;
    this.onFrame?.(performance.now());

    for (const p of this.planes.values()) p.update(dt, t);
    for (const b of this.buses) b.mover.update(dt);

    // File de sûreté : le nombre affiché rejoint la valeur cible ; les départs passent par les postes ouverts.
    const q = this.queue;
    const before = Math.floor(q.shown);
    if (q.shown < q.target) q.shown = Math.min(q.target, q.shown + dt * 45);
    else if (q.shown > q.target) q.shown = Math.max(q.target, q.shown - dt * 18 * q.lanes);
    const after = Math.floor(q.shown);
    if (after < before) {
      const open = this.lanes.filter((l) => l.open);
      for (let i = 0; i < Math.min(before - after, 6); i++) {
        const lane = open[(before + i) % open.length] ?? this.lanes[0];
        this.walk([[-26, -26.5], [-23.5, lane.z], [-17, lane.z], [-14, lane.z], [-50 + (Math.random() - 0.5) * 4, -19], [-50, -14]], i * 0.12, 7);
      }
    }
    this.queueMesh.count = Math.min(200, Math.round(q.shown));

    // Marcheurs.
    const m = new THREE.Matrix4();
    let k = 0;
    this.walkers = this.walkers.filter((w) => {
      if (w.delay > 0) { w.delay -= dt; return true; }
      const target = w.path[w.seg + 1];
      if (!target) return false;
      const d = target.clone().sub(w.pos), dist = d.length(), step = w.speed * dt;
      if (step >= dist) { w.pos.copy(target); w.seg++; } else w.pos.addScaledVector(d, step / dist);
      return w.seg < w.path.length - 1;
    });
    for (const w of this.walkers) { if (w.delay > 0) continue; m.makeTranslation(w.pos.x, w.pos.y + Math.abs(Math.sin(t * 10 + w.seg)) * 0.08, w.pos.z); this.walkMesh.setMatrixAt(k++, m); }
    this.walkMesh.count = k;
    this.walkMesh.instanceMatrix.needsUpdate = true;

    // Messages.
    for (const p of this.particles) {
      if (!p.active) continue;
      p.t += dt / p.dur;
      if (p.t >= 1) { p.active = false; p.mesh.visible = false; this.pulseNode(p.dst, 0.6); this.onArrive?.(p.dst, p.type); continue; }
      const e = p.t < 0.5 ? 2 * p.t * p.t : 1 - Math.pow(-2 * p.t + 2, 2) / 2;
      p.mesh.position.copy(p.curve.getPoint(e));
    }
    for (const n of Object.values(this.nodes)) {
      n.core.rotation.y += dt * (n.up ? 0.8 : 0.1); n.core.rotation.x += dt * 0.3;
      n.shell.rotation.y -= dt * 0.25;
      n.pulse *= Math.exp(-dt * 4);
      const s = 1 + n.pulse * 0.35;
      n.core.scale.setScalar(s);
      n.base.material.emissiveIntensity = n.up ? 0.25 + n.pulse * 0.8 : 0.03;
      if (n.up) n.halo.material.opacity = 0.45 + n.pulse * 0.4;
    }

    // Gates HS clignotantes, feux.
    for (const pad of Object.values(this.gatePads)) if (pad.state === 'down') pad.pad.material.opacity = 0.25 + 0.2 * Math.sin(t * 6);
    else pad.pad.material.opacity = pad.state === 'busy' ? 0.22 : 0.14;
    this.approach.forEach((a, i) => a.scale.setScalar(Math.floor(t * 10) % 10 === 9 - i ? 2.2 : 0.8));
    this.towerLight.visible = Math.sin(t * 3) > 0;

    // Tableau du hall : redessiné s'il change, et deux fois par seconde s'il clignote.
    const now = performance.now(), b = this.board;
    const flashing = b.rows.some((r) => r.flashUntil > now), phase = Math.floor(now / 400);
    if (b.dirty || (flashing && phase !== b.phase) || (b.flashing && !flashing)) { this.drawBoard(now); b.dirty = false; b.phase = phase; }
    b.flashing = flashing;

    // Caméra.
    if (this.cam) {
      this.stepCine(dt);
    } else if (this.tween) {
      this.tween.t = Math.min(1, this.tween.t + dt / 1.4);
      const e = 1 - Math.pow(1 - this.tween.t, 3);
      this.camera.position.lerpVectors(this.tween.from[0], this.tween.to[0], e);
      this.controls.target.lerpVectors(this.tween.from[1], this.tween.to[1], e);
      if (this.tween.t >= 1) this.tween = null;
    } else if (this.followName && this.planes.get(this.followName)) {
      const pos = this.planes.get(this.followName).group.position;
      this.controls.target.lerp(pos, Math.min(1, dt * 3));
      const want = pos.clone().add(new THREE.Vector3(34, 28, 50));
      this.camera.position.lerp(want, Math.min(1, dt * 1.5));
    }
  }
}
