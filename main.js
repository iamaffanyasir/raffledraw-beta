import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { EVENT } from './event.js';
import { sb, rpc, signedIn, watch, winnerName, roleLabel, roleColor, initials, keepAwake } from './backend.js';
import { Sfx } from './sfx.js';
import { Confetti } from './confetti.js';

const $ = (id) => document.getElementById(id);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const sfx = new Sfx();
const confetti = new Confetti($('confetti'));
$('eventSub').textContent = EVENT.eyebrow;
$('eventTitle').textContent = EVENT.title + ' ';
$('eventTitle').append(Object.assign(document.createElement('em'), { textContent: EVENT.titleAccent }));
document.title = `${EVENT.title} ${EVENT.titleAccent}`;

// ------------------------------------------------------------------ math
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const easeInOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
const easeOutCubic = (p) => 1 - Math.pow(1 - p, 3);
const easeInCubic = (p) => p * p * p;
const easeInOutSine = (p) => -(Math.cos(Math.PI * p) - 1) / 2;
const easeOutBack = (p) => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
function bezier(a, b, c, d, t, out) {
  const u = 1 - t;
  return out.set(0, 0, 0).addScaledVector(a, u * u * u).addScaledVector(b, 3 * u * u * t).addScaledVector(c, 3 * u * t * t).addScaledVector(d, t * t * t);
}

// ------------------------------------------------------------------ tweens
const tweens = new Set();
function tween(dur, fn, ease = easeInOutCubic) {
  return new Promise((res) => tweens.add({ t: 0, dur, fn, ease, res }));
}
const wait = (s) => tween(s, () => {}, (x) => x);
function updateTweens(dt) {
  for (const tw of tweens) {
    tw.t += dt;
    const p = Math.min(tw.t / tw.dur, 1);
    tw.fn(tw.ease(p), p);
    if (p >= 1) { tweens.delete(tw); tw.res(); }
  }
}

// ------------------------------------------------------------------ display settings (from Supabase)
// The winner is picked by the database (rpc raffle_draw, started from the tablet).
// This page only plays what it is given.
let settings = { name_style: 'full', show_company: true, reveal_seconds: 8 };
async function loadSettings() {
  const { data } = await sb.from('raffle_settings').select('name_style,show_company,reveal_seconds').eq('id', 1).maybeSingle();
  if (data) settings = data;
}

// ------------------------------------------------------------------ renderer / scene
const renderer = new THREE.WebGLRenderer({ canvas: $('scene'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x081a2b, 14, 34);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 100);

const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 }));
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(innerWidth, innerHeight);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.5, 0.55, 0.9);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ------------------------------------------------------------------ canvas-made textures
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

// RHIC backdrop, after the rhicoman.com hero: navy, a blue glow top right and a teal one
// bottom left, the faint facet outline, and two photographs (the Royal Hospital and the
// venue) framed in the shape of the RHIC mark with a teal outline offset behind them.
const RHIC = { navy900: '#081a2b', navy800: '#0d2c49', navy700: '#124166', blue: '#227ec2', teal600: '#1e9789', teal: '#23ad9e', teal300: '#7ed9cd', ink900: '#0e2233', ink600: '#3e5468', ink400: '#6b7e8f', border: '#dce6ee', surface1: '#f4f8fa' };
// The mark's outline, traced by the website (--logo-clip), in % of a 170:120 box.
const MARK = [[69.4, 0], [85.3, 21.7], [85.9, 25.8], [99.4, 43.3], [99.4, 96.7], [98.2, 99.2], [61.2, 99.2], [34.1, 97.5], [20.6, 78.3], [9.4, 77.5],
  [0.6, 65], [0.6, 52.5], [22.4, 51.7], [18.8, 46.7], [0.6, 45.8], [1.2, 27.5], [17.1, 26.7], [17.1, 2.5], [18.8, 0]];
function markPath(g, x, y, w, h, flip = false) {
  g.beginPath();
  MARK.forEach(([px, py], i) => { const X = x + ((flip ? 100 - px : px) / 100) * w, Y = y + (py / 100) * h; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
  g.closePath();
}
const loadImg = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
const backdropImgs = Promise.all([loadImg('assets/rhic/hospital.jpg'), loadImg('assets/rhic/venue.webp')]);
function drawBackdrop(g, w, h, imgs = []) {
  g.fillStyle = RHIC.navy900; g.fillRect(0, 0, w, h);
  const glow = (x, y, r, rgba) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, rgba); gr.addColorStop(1, 'rgba(8,26,43,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); };
  glow(w * 0.5, h * 0.42, 760, 'rgba(18,65,102,0.75)');   // light behind the box
  glow(w * 0.82, h * 0.18, 900, 'rgba(34,126,194,0.22)');
  glow(w * 0.08, h * 0.85, 760, 'rgba(35,173,158,0.16)');

  // the facet outline, once on each side
  const facets = (tx, ty, sc, flip) => {
    g.save(); g.translate(tx, ty); g.scale(flip ? -sc : sc, sc); g.lineWidth = 1.5 / sc;
    g.strokeStyle = 'rgba(126,217,205,0.10)';
    g.beginPath(); [[400, 40], [560, 120], [640, 300], [600, 520], [400, 640], [200, 520], [160, 300], [240, 120]].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.stroke();
    g.beginPath(); g.moveTo(400, 40); g.lineTo(400, 640); g.moveTo(240, 120); g.lineTo(600, 520); g.moveTo(560, 120); g.lineTo(200, 520); g.moveTo(160, 300); g.lineTo(640, 300); g.stroke();
    g.strokeStyle = 'rgba(35,173,158,0.2)'; g.beginPath(); g.moveTo(640, 300); g.lineTo(600, 520); g.lineTo(400, 640); g.stroke();
    g.restore();
  };
  facets(w - 640, -90, 0.95, false);
  facets(640, -90, 0.95, true);

  // photographs in the mark's shape; the left one mirrored so both face the stage
  const fw = 330, fh = fw * 120 / 170, fy = 150;
  [[60, imgs[0], true], [w - 60 - fw, imgs[1], false]].forEach(([fx, img, flip]) => {
    markPath(g, fx + (flip ? -16 : 16), fy + 16, fw, fh, flip); g.strokeStyle = 'rgba(35,173,158,0.45)'; g.lineWidth = 2; g.stroke();
    g.save(); markPath(g, fx, fy, fw, fh, flip); g.clip();
    g.fillStyle = RHIC.navy800; g.fillRect(fx, fy, fw, fh);
    if (img) { g.globalAlpha = 0.55; const sc = Math.max(fw / img.width, fh / img.height); g.drawImage(img, fx + (fw - img.width * sc) / 2, fy + (fh - img.height * sc) / 2, img.width * sc, img.height * sc); g.globalAlpha = 1; }
    const tint = g.createLinearGradient(0, fy, 0, fy + fh); tint.addColorStop(0, 'rgba(8,26,43,0.15)'); tint.addColorStop(1, 'rgba(8,26,43,0.65)');
    g.fillStyle = tint; g.fillRect(fx, fy, fw, fh);
    g.restore();
  });

  // a few far-off specks of light
  for (let i = 0; i < 120; i++) {
    g.fillStyle = `rgba(${200 + Math.random() * 55 | 0},240,255,${Math.random() * 0.35})`;
    g.beginPath(); g.arc(Math.random() * w, Math.random() * h * 0.45, Math.random() * 1.4, 0, 7); g.fill();
  }
}
scene.background = canvasTex(1920, 1080, (g, w, h) => drawBackdrop(g, w, h));
const backdropReady = backdropImgs.then((imgs) => {
  const c = scene.background.image; drawBackdrop(c.getContext('2d'), c.width, c.height, imgs); scene.background.needsUpdate = true;
});

const glowTex = canvasTex(128, 128, (g, w) => {
  const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(200,245,240,0.55)'); gr.addColorStop(1, 'rgba(126,217,205,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, w);
});

const raysTex = canvasTex(1024, 1024, (g, w) => {
  g.translate(w / 2, w / 2);
  const n = 28;
  for (let i = 0; i < n; i++) {
    g.rotate((Math.PI * 2) / n);
    const lg = g.createLinearGradient(0, 0, 0, w / 2);
    lg.addColorStop(0, 'rgba(200,245,240,0.5)'); lg.addColorStop(1, 'rgba(200,245,240,0)');
    g.fillStyle = lg; g.beginPath(); g.moveTo(0, 0); g.lineTo(-w * 0.045, w / 2); g.lineTo(w * 0.045, w / 2); g.fill();
  }
});

// ------------------------------------------------------------------ loading
const manager = new THREE.LoadingManager();
const assetsReady = new Promise((res) => { manager.onLoad = res; });
new RGBELoader(manager).load('assets/hdr/royal_esplanade_1k.hdr', (hdr) => {
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  hdr.dispose(); pmrem.dispose();
});
scene.environmentIntensity = 0.85;
const fontsReady = Promise.all(['800 64px Archivo', '600 20px Archivo', '400 20px Inter', '600 20px Inter'].map((f) => document.fonts.load(f)));

// ------------------------------------------------------------------ lights
scene.add(new THREE.HemisphereLight(0x7ec8e6, 0x081a2b, 0.45));
const key = new THREE.SpotLight(0xf2f8ff, 3.2, 0, Math.PI / 7, 0.55, 0);
key.position.set(3.5, 10, 5.5); key.target.position.set(0, 1, 0);
key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0005; key.shadow.camera.near = 4; key.shadow.camera.far = 22;
scene.add(key, key.target);
for (const [color, x] of [[0x23ad9e, -6], [0x227ec2, 6]]) {
  const rim = new THREE.SpotLight(color, 3.5, 0, Math.PI / 9, 0.6, 0);
  rim.position.set(x, 5, -5); rim.target.position.set(0, 1.3, 0);
  scene.add(rim, rim.target);
}
const fill = new THREE.DirectionalLight(0xd6ecff, 0.5); fill.position.set(-4, 3, 7); scene.add(fill);
const jarLight = new THREE.PointLight(0x7ed9cd, 0, 4, 1.2); jarLight.position.set(0, 1.2, 0); scene.add(jarLight);
const heroLight = new THREE.PointLight(0xdff7ff, 0, 5, 1.2); scene.add(heroLight);

// ------------------------------------------------------------------ stage
// Stage in the website's palette: a lacquered navy table top, brushed-steel frame, navy pedestal.
const tableMat = new THREE.MeshPhysicalMaterial({ color: 0x1b4566, roughness: 0.32, metalness: 0.1, clearcoat: 0.8, clearcoatRoughness: 0.2 });
const frameMat = new THREE.MeshStandardMaterial({ color: 0xdfe9f0, metalness: 1, roughness: 0.2 });
const pedestalMat = new THREE.MeshPhysicalMaterial({ color: 0x124166, roughness: 0.6, sheen: 0.5, sheenColor: new THREE.Color(0x227ec2), sheenRoughness: 0.5 });

const table = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.14, 96), tableMat);
table.position.y = -0.07; table.receiveShadow = true; scene.add(table);
for (const y of [0, -0.14]) {
  const trim = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.03, 12, 160), frameMat);
  trim.rotation.x = Math.PI / 2; trim.position.y = y; scene.add(trim);
}
const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.55, 1.5, 96), pedestalMat);
pedestal.position.y = -0.14 - 0.75; pedestal.receiveShadow = true; scene.add(pedestal);
// the website's teal "thread", run round the pedestal
const thread = new THREE.Mesh(new THREE.TorusGeometry(2.43, 0.012, 8, 200), new THREE.MeshBasicMaterial({ color: 0x23ad9e }));
thread.rotation.x = Math.PI / 2; thread.position.y = -0.42; scene.add(thread);
const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ color: 0x081a2b, roughness: 0.35, metalness: 0.3 }));
floor.rotation.x = -Math.PI / 2; floor.position.y = -1.64; floor.receiveShadow = true; scene.add(floor);

// ------------------------------------------------------------------ glass box
const BOX_Y0 = 0.3;          // bottom of the glass box (top of the plinth)
const HB = 1.1;              // half width / depth of the box
const BH = 2.1;              // box height
const BOX_TOP = BOX_Y0 + BH;
const HOLE_R = 0.5;          // round opening in the lid

const plinth = new THREE.Mesh(new THREE.BoxGeometry(2 * HB + 0.3, BOX_Y0, 2 * HB + 0.3), frameMat);
plinth.position.y = BOX_Y0 / 2; plinth.castShadow = plinth.receiveShadow = true; scene.add(plinth);
const drawPlate = (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#124166'); gr.addColorStop(1, '#0d2c49');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = '#23ad9e'; g.fillRect(0, h - 8, w, 8);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  setFont(g, 800, 62, 'Archivo', 'semi-expanded'); if ('letterSpacing' in g) g.letterSpacing = '12px';
  g.fillStyle = '#ffffff'; g.fillText('LUCKY DRAW', w / 2, h / 2);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
  const tw = g.measureText('LUCKY DRAW').width;
  g.fillStyle = '#23ad9e'; g.fillRect(w / 2 - tw / 2 - 70, h / 2 - 2, 44, 3); g.fillRect(w / 2 + tw / 2 + 26, h / 2 - 2, 44, 3);
};
const plateTex = canvasTex(1024, 128, drawPlate);
const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 0.2125), new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.4, metalness: 0.3 }));
plate.position.set(0, BOX_Y0 / 2, HB + 0.151); scene.add(plate);

const glassMat = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, roughness: 0.03, metalness: 0, transmission: 1, thickness: 0.06, ior: 1.45,
  clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.0, side: THREE.DoubleSide,
  attenuationColor: new THREE.Color(0xdff3ff), attenuationDistance: 3,
});
const T = 0.04; // glass thickness
const boxGroup = new THREE.Group(); scene.add(boxGroup);
const panel = (w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), glassMat); m.position.set(x, y, z); boxGroup.add(m); };
panel(2 * HB, BH, T, 0, BOX_Y0 + BH / 2, HB);   // front
panel(2 * HB, BH, T, 0, BOX_Y0 + BH / 2, -HB);  // back
panel(T, BH, 2 * HB, HB, BOX_Y0 + BH / 2, 0);   // right
panel(T, BH, 2 * HB, -HB, BOX_Y0 + BH / 2, 0);  // left
// lid with a round opening
const lidShape = new THREE.Shape();
lidShape.moveTo(-HB, -HB); lidShape.lineTo(HB, -HB); lidShape.lineTo(HB, HB); lidShape.lineTo(-HB, HB); lidShape.closePath();
const hole = new THREE.Path(); hole.absarc(0, 0, HOLE_R, 0, Math.PI * 2, true); lidShape.holes.push(hole);
const lid = new THREE.Mesh(new THREE.ExtrudeGeometry(lidShape, { depth: T, bevelEnabled: false, curveSegments: 64 }), glassMat);
lid.rotation.x = -Math.PI / 2; lid.position.y = BOX_TOP - T / 2; boxGroup.add(lid);
// gold frame along every edge
const bar = (w, h, d, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), frameMat); m.position.set(x, y, z); m.castShadow = true; boxGroup.add(m); };
const F = 0.07;
for (const sx of [-1, 1]) for (const sz of [-1, 1]) bar(F, BH + F, F, sx * HB, BOX_Y0 + BH / 2, sz * HB);
for (const y of [BOX_Y0 + F / 2, BOX_TOP]) {
  for (const sz of [-1, 1]) bar(2 * HB + F, F, F, 0, y, sz * HB);
  for (const sx of [-1, 1]) bar(F, F, 2 * HB + F, sx * HB, y, 0);
}
for (const sx of [-1, 1]) for (const sy of [BOX_Y0, BOX_TOP]) for (const sz of [-1, 1]) {
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.065, 24, 16), frameMat);
  knob.position.set(sx * HB, sy + (sy === BOX_Y0 ? 0.035 : 0), sz * HB); boxGroup.add(knob);
}
const rim = new THREE.Mesh(new THREE.TorusGeometry(HOLE_R, 0.04, 16, 96), frameMat);
rim.rotation.x = Math.PI / 2; rim.position.y = BOX_TOP + 0.01; boxGroup.add(rim);

// ------------------------------------------------------------------ ticket textures
const TW = 1.6, TH = 1.1, TL = TH / 2, S0 = 0.3, FOLD = Math.PI * 0.86;
function ticketPath(g, w, h, cut, r) {
  g.beginPath(); g.moveTo(r, 0); g.lineTo(w - cut, 0); g.lineTo(w, cut);
  g.lineTo(w, h - r); g.quadraticCurveTo(w, h, w - r, h); g.lineTo(r, h); g.quadraticCurveTo(0, h, 0, h - r);
  g.lineTo(0, r); g.quadraticCurveTo(0, 0, r, 0); g.closePath();
}
/** Canvas font with Archivo's width axis (the website sets its headings at 110%). */
function setFont(g, weight, size, family, stretch = 'normal') {
  g.font = `${weight} ${size}px ${family}`;
  if ('fontStretch' in g) g.fontStretch = stretch;
}

const outerCanvas = document.createElement('canvas'); outerCanvas.width = 512; outerCanvas.height = 352;
function drawOuter() {
  const g = outerCanvas.getContext('2d'), w = 512, h = 352;
  g.clearRect(0, 0, w, h);
  ticketPath(g, w, h, 46, 12); g.save(); g.clip();
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  // the facet outline, faint, and the thread with its dot
  g.strokeStyle = 'rgba(8,26,43,0.10)'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(w * 0.5, 0); g.lineTo(w, h * 0.5); g.lineTo(w * 0.5, h); g.lineTo(0, h * 0.5); g.closePath(); g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const cy of [h * 0.25, h * 0.75]) {
    g.strokeStyle = 'rgba(8,26,43,0.45)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(40, cy + 30); g.lineTo(150, cy + 30); g.stroke();
    g.fillStyle = 'rgba(8,26,43,0.45)'; g.beginPath(); g.arc(150, cy + 30, 7, 0, 7); g.fill();
    setFont(g, 800, 40, 'Archivo', 'semi-expanded'); if ('letterSpacing' in g) g.letterSpacing = '6px';
    g.fillStyle = 'rgba(8,26,43,0.7)'; g.fillText('LUCKY DRAW', w / 2 + 30, cy - 8);
    if ('letterSpacing' in g) g.letterSpacing = '0px';
  }
  g.restore();
}
const outerTex = new THREE.CanvasTexture(outerCanvas);
outerTex.colorSpace = THREE.SRGBColorSpace; outerTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
drawOuter();

const badgeCanvas = document.createElement('canvas'); badgeCanvas.width = 1280; badgeCanvas.height = 880;
const badgeTex = new THREE.CanvasTexture(badgeCanvas);
badgeTex.colorSpace = THREE.SRGBColorSpace; badgeTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

/** d: a raffle_draws row. Drawn as the winner's badge, inside the ticket that unfolds:
 *  a white card with the website's cut corner, a role band, and its type and colours. */
function drawTicket(d) {
  const winner = winnerName(d, settings.name_style);
  const role = roleLabel(d.role).toUpperCase();
  const color = roleColor(d.role);
  const designation = d.winner_designation || '';
  const company = settings.show_company ? (d.winner_company || '') : '';
  const country = (d.winner_country || '').toUpperCase();
  const g = badgeCanvas.getContext('2d'), w = 1280, h = 880;
  const spacing = (px) => { if ('letterSpacing' in g) g.letterSpacing = px; };
  const fit = (text, weight, max, maxW, family = 'Inter', stretch = 'normal') => {
    let size = max + 2; do { size -= 2; setFont(g, weight, size, family, stretch); } while (g.measureText(text).width > maxW && size > 18);
    return size;
  };
  g.clearRect(0, 0, w, h);
  ticketPath(g, w, h, 120, 28); g.save(); g.clip();
  const bg = g.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#ffffff'); bg.addColorStop(1, RHIC.surface1);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);

  // role band
  const bw = 250;
  g.fillStyle = color; g.fillRect(0, 0, bw, h);
  const sh = g.createLinearGradient(0, 0, bw, 0); sh.addColorStop(0, 'rgba(8,26,43,0.22)'); sh.addColorStop(1, 'rgba(255,255,255,0.06)');
  g.fillStyle = sh; g.fillRect(0, 0, bw, h);
  g.save(); g.translate(bw / 2 + 4, h / 2); g.rotate(-Math.PI / 2);
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffffff';
  spacing('10px'); fit(role, 800, 66, 720, 'Archivo', 'semi-expanded'); g.fillText(role, 0, -22);
  spacing('6px'); g.globalAlpha = 0.8; setFont(g, 600, 28, 'Archivo', 'semi-expanded');
  g.fillText(`NO. ${String(d.draw_no).padStart(4, '0')}`, 0, 46); g.globalAlpha = 1; spacing('0px');
  g.restore();

  const x = bw + 90, maxW = w - x - 90;
  g.textAlign = 'left'; g.textBaseline = 'middle';
  // eyebrow: — LUCKY WINNER
  g.fillStyle = RHIC.teal; g.fillRect(x, 128, 44, 4);
  g.fillStyle = RHIC.teal600; spacing('7px'); setFont(g, 600, 30, 'Archivo', 'semi-expanded'); g.fillText('LUCKY WINNER', x + 62, 131); spacing('0px');

  // initials in the RHIC mark's shape, top right under the cut corner
  const mw = 210, mh = mw * 120 / 170, mx = w - 110 - mw, my = 175;
  markPath(g, mx + 12, my + 12, mw, mh); g.strokeStyle = RHIC.teal; g.lineWidth = 3; g.stroke();
  markPath(g, mx, my, mw, mh);
  const mg = g.createLinearGradient(mx, my, mx + mw, my + mh); mg.addColorStop(0, '#124166'); mg.addColorStop(0.55, '#1b6e96'); mg.addColorStop(1, '#23ad9e');
  g.fillStyle = mg; g.fill();
  g.textAlign = 'center'; g.fillStyle = '#ffffff'; setFont(g, 800, 64, 'Archivo', 'semi-expanded');
  g.fillText(initials(d.winner_name), mx + mw * 0.6, my + mh * 0.5 + 2);
  g.textAlign = 'left';

  // name, in the website's headline style, then the details
  const nameW = mx - x - 40;
  // beside the initials if it fits there at a good size, otherwise on its own line under them
  g.fillStyle = RHIC.navy900;
  const nameFits = fit(winner.toUpperCase(), 800, 92, nameW, 'Archivo', 'semi-expanded') >= 66;
  if (!nameFits) fit(winner.toUpperCase(), 800, 84, maxW, 'Archivo', 'semi-expanded');
  g.fillText(winner.toUpperCase(), x, nameFits ? 300 : 420);
  let y = nameFits ? 404 : 504;
  if (designation) { g.fillStyle = RHIC.ink600; fit(designation, 400, 42, maxW); g.fillText(designation, x, y); y += 62; }
  if (company) { g.fillStyle = RHIC.navy700; fit(company, 600, 44, maxW); g.fillText(company, x, y); y += 64; }
  if (country) { g.fillStyle = RHIC.teal600; spacing('6px'); fit(country, 600, 28, maxW, 'Archivo', 'semi-expanded'); g.fillText(country, x, y); spacing('0px'); }

  // footer: a hairline, the note, and the thread ending in its dot
  g.fillStyle = RHIC.border; g.fillRect(x, h - 168, maxW, 2);
  g.fillStyle = RHIC.ink400; fit(EVENT.collectNote, 400, 32, maxW - 120); g.fillText(EVENT.collectNote, x, h - 108);
  g.strokeStyle = RHIC.teal; g.lineWidth = 4; g.beginPath(); g.moveTo(w - 260, h - 108); g.lineTo(w - 110, h - 108); g.stroke();
  g.fillStyle = RHIC.teal300; g.beginPath(); g.arc(w - 110, h - 108, 9, 0, 7); g.fill();
  // brand bar along the bottom edge
  const bb = g.createLinearGradient(bw, 0, w, 0); bb.addColorStop(0, '#124166'); bb.addColorStop(0.5, '#1b6e96'); bb.addColorStop(1, '#23ad9e');
  g.fillStyle = bb; g.fillRect(bw, h - 14, w - bw, 14);

  // fold crease
  const cr = g.createLinearGradient(0, h / 2 - 14, 0, h / 2 + 14);
  cr.addColorStop(0, 'rgba(0,0,0,0)'); cr.addColorStop(0.5, 'rgba(8,26,43,0.10)'); cr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = cr; g.fillRect(0, h / 2 - 14, w, 28);
  g.restore();
  badgeTex.needsUpdate = true;
}

// ------------------------------------------------------------------ hero ticket (the one that is drawn)
function halfGeo(yMin, back, uvFn) {
  const geo = new THREE.PlaneGeometry(TW, TL);
  geo.translate(0, yMin + TL / 2, 0);
  if (back) { geo.rotateY(Math.PI); geo.translate(0, 0, -0.004); }
  const p = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) { const [u, v] = uvFn(p.getX(i), p.getY(i)); uv.setXY(i, u, v); }
  return geo;
}
const frontUV = (x, y) => [x / TW + 0.5, 0.5 + 0.5 * (y / TL)];
const bottomBackUV = (x, y) => [0.5 - x / TW, 0.5 + 0.5 * (y / TL)];
const topBackUV = (x, y) => [x / TW + 0.5, 0.5 - 0.5 * (y / TL)];

const innerMat = new THREE.MeshStandardMaterial({ map: badgeTex, roughness: 0.8, alphaTest: 0.5, emissive: 0xffffff, emissiveMap: badgeTex, emissiveIntensity: 0 });
const outerMat = new THREE.MeshStandardMaterial({ map: outerTex, roughness: 0.75, alphaTest: 0.5 });
const hero = new THREE.Group();
const pivot = new THREE.Group();
hero.add(new THREE.Mesh(halfGeo(-TL, false, frontUV), innerMat), new THREE.Mesh(halfGeo(-TL, true, bottomBackUV), outerMat), pivot);
pivot.add(new THREE.Mesh(halfGeo(0, false, frontUV), innerMat), new THREE.Mesh(halfGeo(0, true, topBackUV), outerMat));
hero.visible = false; scene.add(hero);

const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xbff0ea, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
scene.add(glow);
const rays = new THREE.Group();
const raysMesh = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), new THREE.MeshBasicMaterial({ map: raysTex, color: 0xbff0ea, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
rays.add(raysMesh); scene.add(rays);

// ------------------------------------------------------------------ tickets inside the box
function mergeGeos(geos) {
  const out = new THREE.BufferGeometry(), data = { position: [], normal: [], uv: [] };
  for (let geo of geos) { geo = geo.index ? geo.toNonIndexed() : geo; for (const k in data) data[k].push(...geo.attributes[k].array); }
  for (const k in data) out.setAttribute(k, new THREE.Float32BufferAttribute(data[k], k === 'uv' ? 2 : 3));
  return out;
}
const halfA = new THREE.PlaneGeometry(TW * S0, TL * S0, 10, 3); halfA.translate(0, -TL * S0 / 2, 0);
const halfB = new THREE.PlaneGeometry(TW * S0, TL * S0, 10, 3); halfB.translate(0, TL * S0 / 2, 0);
for (const [geo, flip] of [[halfA, false], [halfB, true]]) {
  const uv = geo.attributes.uv, pos = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) {
    uv.setY(i, flip ? 0.5 - 0.5 * uv.getY(i) : 0.5 * uv.getY(i));
    const nx = pos.getX(i) / (TW * S0 / 2), ny = Math.abs(pos.getY(i)) / (TL * S0);
    pos.setZ(i, (flip ? -1 : 1) * (0.035 * S0 * (1 - nx * nx) + 0.02 * S0 * ny * ny)); // gentle paper curl
  }
  geo.computeVertexNormals();
}
halfB.rotateX(FOLD);
const TICKET_COLORS = ['#ffffff', '#23ad9e', '#7ed9cd', '#227ec2', '#dce6ee', '#1e9789', '#4f9ed8', '#ffffff', '#a8e6de', '#2f8fd0', '#f4f8fa', '#5fc4b8'];
const N = 60;
const ticketMesh = new THREE.InstancedMesh(mergeGeos([halfA, halfB]),
  new THREE.MeshStandardMaterial({ map: outerTex, roughness: 0.75, alphaTest: 0.5, side: THREE.DoubleSide }), N);
ticketMesh.castShadow = true; ticketMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(ticketMesh);
const tickets = [];
function placeTicket(tk) {
  tk.r = Math.sqrt(Math.random()) * 0.95; tk.theta = rand(0, Math.PI * 2);
  tk.baseY = BOX_Y0 + 0.12 + Math.pow(Math.random(), 1.4) * 0.7;
  tk.rx = rand(0, 6.28); tk.ry = rand(0, 6.28); tk.rz = rand(0, 6.28);
}
for (let i = 0; i < N; i++) {
  const tk = { speed: rand(0.6, 1.4), amp: rand(0.4, 1.5), freq: rand(1.6, 3.4), phase: rand(0, 6.28),
    sx: rand(-3, 3), sy: rand(-3, 3), sz: rand(-3, 3), color: new THREE.Color(TICKET_COLORS[i % TICKET_COLORS.length]),
    pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  placeTicket(tk); tickets.push(tk);
  ticketMesh.setColorAt(i, tk.color);
}
let mix = 0, hiddenIdx = -1;
const _m = new THREE.Matrix4(), _e = new THREE.Euler(), _one = new THREE.Vector3(1, 1, 1), _zero = new THREE.Vector3(0, 0, 0);
function updateTickets(dt, t) {
  for (let i = 0; i < N; i++) {
    const tk = tickets[i];
    tk.theta += dt * mix * 2.4 * tk.speed;
    let y = tk.baseY + mix * tk.amp * Math.abs(Math.sin(t * tk.freq + tk.phase));
    y = Math.min(y, BOX_TOP - 0.35);
    const lim = HB - 0.3;
    tk.pos.set(clamp(tk.r * Math.cos(tk.theta), -lim, lim), y, clamp(tk.r * Math.sin(tk.theta), -lim, lim));
    tk.rx += dt * mix * tk.sx * 2; tk.ry += dt * mix * tk.sy * 2; tk.rz += dt * mix * tk.sz * 2;
    const wob = 0.03 * Math.sin(t * 0.8 + tk.phase);
    tk.quat.setFromEuler(_e.set(tk.rx + wob, tk.ry, tk.rz - wob));
    _m.compose(tk.pos, tk.quat, i === hiddenIdx ? _zero : _one);
    ticketMesh.setMatrixAt(i, _m);
  }
  ticketMesh.instanceMatrix.needsUpdate = true;
}

// ------------------------------------------------------------------ particles
class Sparkles {
  constructor(n) {
    this.n = n; this.cursor = 0;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3); this.col = new Float32Array(n * 3);
    this.size = new Float32Array(n); this.alpha = new Float32Array(n); this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uScale; attribute float aSize; attribute float aAlpha; attribute vec3 aColor; varying float vA; varying vec3 vC;
        void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize * uScale / max(-mv.z, 0.05);
          gl_Position = projectionMatrix * mv; vA = aAlpha; vC = aColor; }`,
      fragmentShader: `varying float vA; varying vec3 vC;
        void main(){ vec2 c = gl_PointCoord - 0.5; float d = length(c); float a = smoothstep(0.5, 0.0, d); a *= a;
          float star = max(0.0, 1.0 - abs(c.x * c.y) * 80.0) * smoothstep(0.5, 0.1, d);
          float k = a + star * 0.7; gl_FragColor = vec4(vC * k, k * vA); }`,
    });
    this.points = new THREE.Points(geo, this.mat); this.points.frustumCulled = false; this.geo = geo;
  }
  emit(p, count, { speed = 0.5, size = 0.06, life = 1.2, color = [1.3, 2.2, 2.1], spread = 0.05, up = 0 } = {}) {
    for (let k = 0; k < count; k++) {
      const i = this.cursor; this.cursor = (this.cursor + 1) % this.n;
      const dir = V(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(speed * rand(0.3, 1));
      this.pos.set([p.x + rand(-spread, spread), p.y + rand(-spread, spread), p.z + rand(-spread, spread)], i * 3);
      this.vel.set([dir.x, dir.y + up, dir.z], i * 3);
      const tint = rand(0.7, 1.2); this.col.set([color[0] * tint, color[1] * tint, color[2] * tint], i * 3);
      this.size[i] = size * rand(0.5, 1.3); this.life[i] = this.max[i] = life * rand(0.6, 1.2);
    }
  }
  update(dt) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const f = Math.pow(0.35, dt);
      for (let a = 0; a < 3; a++) { this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt; this.vel[i * 3 + a] *= f; }
      this.vel[i * 3 + 1] += 0.15 * dt;
      const p = this.life[i] / this.max[i];
      this.alpha[i] = Math.max(0, Math.min(1, p * 3) * (0.6 + 0.4 * Math.sin(this.life[i] * 30 + i)));
    }
    for (const k of ['position', 'aColor', 'aSize', 'aAlpha']) this.geo.attributes[k].needsUpdate = true;
  }
}
const sparkles = new Sparkles(1500); scene.add(sparkles.points);

const DUST = 260;
const dustGeo = new THREE.BufferGeometry();
const dustPos = new Float32Array(DUST * 3);
for (let i = 0; i < DUST; i++) dustPos.set([rand(-9, 9), rand(-1.5, 7), rand(-10, 3)], i * 3);
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ map: glowTex, size: 0.07, color: 0x7ed9cd, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending }));
scene.add(dust);

// ------------------------------------------------------------------ camera rig
const CAM = {
  overview: { pos: V(0, 3.0, 8.6), target: V(0, 1.25, 0) },
  close: { pos: V(0, 2.35, 4.4), target: V(0, 1.1, 0) },
  lift: { pos: V(0, 3.45, 4.7), target: V(0, 3.3, 0) },
};
const cam = { pos: CAM.overview.pos.clone(), target: CAM.overview.target.clone(), sway: 1 };
let elapsed = 0;
function applyCamera() {
  const f = Math.max(1, 1.45 / camera.aspect); // pull back on narrow / portrait screens
  camera.position.copy(cam.pos).sub(cam.target).multiplyScalar(f).add(cam.target);
  camera.position.x += Math.sin(elapsed * 0.25) * 0.6 * cam.sway;
  camera.position.y += Math.sin(elapsed * 0.33) * 0.15 * cam.sway;
  camera.lookAt(cam.target);
}
function camTo(st, dur, ease = easeInOutCubic) {
  const p0 = cam.pos.clone(), t0 = cam.target.clone();
  return tween(dur, (e) => { cam.pos.lerpVectors(p0, st.pos, e); cam.target.lerpVectors(t0, st.target, e); }, ease);
}
function finalTicketPose() {
  applyCamera(); camera.updateMatrixWorld();
  const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const d = Math.max(TH / (0.5 * 2 * tanH), TW / (0.8 * 2 * tanH * camera.aspect));
  const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
  return { pos: camera.position.clone().addScaledVector(dir, d), quat: camera.quaternion.clone(), dir };
}

// ------------------------------------------------------------------ UI
const ui = { controls: $('controls'), top: $('resultTop'), bottom: $('resultBottom') };
function setUI(mode) {
  ui.controls.classList.toggle('hidden', mode !== 'idle');
  ui.top.classList.toggle('hidden', mode !== 'result');
  ui.bottom.classList.toggle('hidden', mode !== 'result');
  document.body.classList.toggle('busy', mode !== 'idle');
  document.body.classList.toggle('revealed', mode === 'result');
}
let statusTimer;
function flashStatus(msg) {
  const s = $('status'); s.textContent = msg; s.classList.remove('hidden');
  clearTimeout(statusTimer); statusTimer = setTimeout(() => s.classList.add('hidden'), 3500);
}
function setLink(s) {
  const dot = $('linkDot');
  dot.className = s; dot.title = s === 'live' ? 'Connected' : s === 'polling' ? 'Reconnecting… (still checking every few seconds)' : 'Offline';
}

// ------------------------------------------------------------------ draw sequence
let phase = 'loading', trail = false, floatBase = null;

/** d: a raffle_draws row, already decided by the database. */
async function startDraw(d) {
  if (phase !== 'idle') return;
  phase = 'drawing';
  await loadSettings().catch(() => {});
  drawTicket(d);
  $('resTier').textContent = roleLabel(d.role); $('resTier').style.background = roleColor(d.role);
  $('resWinner').textContent = winnerName(d, settings.name_style);
  $('resCompany').textContent = [d.winner_designation, settings.show_company ? d.winner_company : ''].filter(Boolean).join(' · ');
  setUI('busy');

  // 1. zoom into the box
  sfx.click(); sfx.whoosh(1.6);
  tween(1.3, (e) => { cam.sway = 1 - e; });
  await camTo(CAM.close, 1.8);

  // 2. shuffle the tickets
  sfx.rumbleStart();
  tween(0.7, (e) => { mix = e; jarLight.intensity = e * 4; }, easeInCubic);
  await wait(2.3);

  // 3. one ticket levitates out of the box
  let best = 0;
  for (let i = 1; i < N; i++) if (tickets[i].pos.y > tickets[best].pos.y) best = i;
  hiddenIdx = best;
  const tk = tickets[best];
  hero.position.copy(tk.pos); hero.quaternion.copy(tk.quat); hero.scale.setScalar(S0);
  pivot.rotation.x = FOLD; outerMat.color.copy(tk.color); innerMat.emissiveIntensity = 0; hero.visible = true;
  sfx.rumbleStop(); sfx.levitate(3.6);
  tween(1.2, (e) => { mix = 1 - e; jarLight.intensity = 4 * (1 - e); });
  trail = true;
  const P0 = hero.position.clone(), P1 = V(P0.x * 0.3, BOX_Y0 + 1.5, P0.z * 0.3), P2 = V(0, BOX_TOP + 0.1, 0), P3 = V(0, 3.45, 0);
  const e0 = new THREE.Euler().setFromQuaternion(hero.quaternion);
  const spinEnd = e0.y + Math.PI * 4;
  const camP0 = cam.pos.clone(), camT0 = cam.target.clone();
  await tween(3.6, (e, p) => {
    bezier(P0, P1, P2, P3, e, hero.position);
    hero.position.y += Math.sin(p * Math.PI * 3) * 0.03;
    hero.rotation.set(lerp(e0.x, 0.12, e), lerp(e0.y, spinEnd, e), lerp(e0.z, 0, e));
    heroLight.intensity = Math.min(1, p * 3) * 3;
    glow.material.opacity = Math.min(1, p * 2) * 0.9;
    const ce = easeInOutCubic(clamp((p - 0.2) / 0.8, 0, 1));
    cam.pos.lerpVectors(camP0, CAM.lift.pos, ce); cam.target.lerpVectors(camT0, CAM.lift.target, ce);
  }, easeInOutSine);

  // 4. the ticket flies to the viewer
  const fin = finalTicketPose();
  const p0 = hero.position.clone(), q0 = hero.quaternion.clone();
  sfx.whoosh(1.1);
  await tween(1.4, (e) => {
    hero.position.lerpVectors(p0, fin.pos, e); hero.position.y += Math.sin(e * Math.PI) * 0.25;
    hero.quaternion.slerpQuaternions(q0, fin.quat, e);
    hero.scale.setScalar(lerp(S0, 1, e));
    heroLight.intensity = lerp(3, 0.3, e);
  });
  trail = false;
  await wait(0.2);

  // 5. unfold
  sfx.unfold();
  rays.position.copy(fin.pos).addScaledVector(fin.dir, 1.2); rays.quaternion.copy(fin.quat);
  await tween(1.15, (e, p) => {
    pivot.rotation.x = FOLD * (1 - e);
    innerMat.emissiveIntensity = 0.08 * p;
    bloom.strength = lerp(0.5, 0.18, p);
    raysMesh.material.opacity = 0.35 * p;
    glow.material.opacity = 0.9 - 0.5 * p;
  }, easeOutBack);

  // 6. reveal
  sfx.fanfare(); confetti.burst();
  sparkles.emit(hero.position, 220, { speed: 3.2, size: 0.05, life: 1.6, spread: 0.4 });
  tween(0.6, (e, p) => { glow.material.opacity = 0.4 + Math.sin(p * Math.PI) * 0.4; }, (x) => x);
  floatBase = hero.position.clone();
  setUI('result');
  phase = 'result';

  // 7. hold the result, then clear the stage by itself (there is no button on the TV)
  await wait(settings.reveal_seconds || 8);
  await nextDraw();
}

async function nextDraw() {
  if (phase !== 'result') return;
  phase = 'leaving';
  setUI('busy'); floatBase = null; sfx.whoosh(1.2);
  const p0 = hero.position.clone(), away = p0.clone().add(V(0, 2.8, -1.5));
  const rays0 = raysMesh.material.opacity;
  tween(0.7, (e) => { raysMesh.material.opacity = rays0 * (1 - e); glow.material.opacity = 0.4 * (1 - e); heroLight.intensity = 0.3 * (1 - e); bloom.strength = lerp(0.18, 0.5, e); });
  tween(0.9, (e) => {
    hero.position.lerpVectors(p0, away, e); hero.scale.setScalar(lerp(1, 0.25, e));
    pivot.rotation.x = FOLD * e;
  }, easeInCubic).then(() => { hero.visible = false; });
  tween(1.6, (e) => { cam.sway = e; });
  await camTo(CAM.overview, 2.0);
  placeTicket(tickets[hiddenIdx]); hiddenIdx = -1;
  phase = 'idle'; setUI('idle');
}

// ------------------------------------------------------------------ draws from the tablet
// Realtime brings a new draw instantly; the heartbeat (every few seconds) also returns every draw
// still 'playing', so a dropped connection or a reload never loses one. `seen` makes sure each
// draw plays once, in order.
const seen = new Set(), queue = [];
let pumping = false;
function enqueue(d) {
  if (!d || d.status !== 'playing' || seen.has(d.id)) return;
  seen.add(d.id); queue.push(d); queue.sort((a, b) => a.id - b.id);
  pump();
}
async function pump() {
  if (pumping || phase === 'loading') return;
  pumping = true;
  try {
    while (queue.length) {
      const d = queue.shift();
      await startDraw(d);
      await rpc('raffle_finish', { p_draw_id: d.id }).catch((e) => console.warn('finish failed', e));
    }
  } finally { pumping = false; }
}
async function heartbeat() {
  try {
    const playing = await rpc('raffle_screen_ping');
    (playing || []).forEach(enqueue);
    if ($('linkDot').className === 'offline') setLink('polling');
  } catch (e) { console.warn('heartbeat failed', e); if (!navigator.onLine) setLink('offline'); }
}

// ------------------------------------------------------------------ input
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
}
$('fsBtn').addEventListener('click', toggleFullscreen);
addEventListener('keydown', (ev) => { if (ev.key === 'f' || ev.key === 'F') toggleFullscreen(); });

// ------------------------------------------------------------------ loop
function onResize() {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  sparkles.mat.uniforms.uScale.value = (innerHeight * renderer.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
}
addEventListener('resize', onResize); onResize();

const clock = new THREE.Clock();
const _toCam = new THREE.Vector3();
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  updateTweens(dt);
  updateTickets(dt, elapsed);
  if (trail && hero.visible) sparkles.emit(hero.position, 4, { speed: 0.35, size: 0.045, life: 1.1, spread: 0.12, up: -0.1 });
  if (mix > 0.3) sparkles.emit(V(rand(-0.6, 0.6), rand(0.4, 1.8), rand(-0.6, 0.6)), 1, { speed: 0.4, size: 0.035, color: [0.9, 2.0, 2.0] });
  sparkles.update(dt);
  if (floatBase) {
    hero.position.copy(floatBase); hero.position.y += Math.sin(elapsed * 1.6) * 0.025;
    if (elapsed % 0.1 < dt) sparkles.emit(floatBase.clone().add(V(rand(-0.9, 0.9), rand(-0.6, 0.6), 0)), 1, { speed: 0.1, size: 0.04, life: 1.4 });
  }
  raysMesh.rotation.z += dt * 0.15;
  heroLight.position.copy(hero.position).add(V(0, 0.2, 0.5));
  glow.position.copy(hero.position).addScaledVector(_toCam.subVectors(camera.position, hero.position).normalize(), -0.5 * hero.scale.x);
  glow.scale.setScalar(hero.scale.x * 3.2);
  dust.rotation.y = elapsed * 0.01; dust.position.y = Math.sin(elapsed * 0.2) * 0.15;
  applyCamera();
  composer.render();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ boot
const sample = { draw_no: 0, role: 'visitor', attendee_id: '0', winner_name: 'Lucky Winner', winner_company: 'Company', winner_designation: 'Designation', winner_country: 'Oman' };
Promise.all([assetsReady, fontsReady, backdropReady, signedIn('screen')]).then(async () => {
  drawOuter(); outerTex.needsUpdate = true;
  drawPlate(plateTex.image.getContext('2d'), 1024, 128); plateTex.needsUpdate = true;
  await loadSettings().catch(() => {});
  drawTicket(sample);
  hero.visible = true; applyCamera(); renderer.compile(scene, camera); hero.visible = false; // warm up shaders
  $('loader').classList.add('done');
  phase = 'idle'; setUI('idle');
  keepAwake();
  setLink('polling');
  watch(['raffle_draws'], (_t, p) => { if (p.eventType === 'INSERT') enqueue(p.new); }, setLink);
  heartbeat(); setInterval(heartbeat, 4000);
  pump();
});
requestAnimationFrame(frame);
