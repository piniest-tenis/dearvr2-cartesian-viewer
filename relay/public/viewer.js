import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const RANGE = 6;          // world units from center (0.5 normalized) to edge
const TRAIL_LEN = 512;    // trail buffer capacity (points)
const TRAIL_MAX_AGE = 7;  // seconds — trail fully fades to 0 by this age
const TRAIL_GLOW_AGE = 2; // seconds — glowing head of the trail
const TRAIL_HEAD_OPACITY = 0.8; // opacity at the trail head (origin)
const MARKER_R = 0.06;    // base ball radius (scaled by Stereo Width)
const STALE_OPACITY = 0.35;
const DIM_OPACITY = 0.15;  // non-matching pawns while the legend filter is active
const WIDTH_SCALE_MIN = 0.55;
const WIDTH_SCALE_MAX = 2.0;
const DEFAULT_WIDTH = 0.13;
const DISPLAYS = ['human', 'ball', 'x'];
const DISTANCE_SCALE = 30;            // meters per normalized unit (label = distance * scale)
const RING_DISTANCES = [0.1, 0.25, 0.4, 0.5]; // normalized distances for concentric rings
const BLOOM_THRESHOLD = 0.9;          // luminance above which pixels bloom
const BLOOM_STRENGTH = 0.15;
const BLOOM_RADIUS = 0.5;
const SELECT_EMISSIVE_INTENSITY = 3.0; // boost so the pawn-colored emissive blooms
const HOVER_EMISSIVE = 0x335588;      // subtle hover highlight

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const objects = new Map(); // id -> { id, mesh, label, labelEl, nameEl, coordsEl, trail, color, history, stale, hidden, width }

// ---------------------------------------------------------------------------
// Renderer / scene / camera
// ---------------------------------------------------------------------------
const container = document.getElementById('scene');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x10141a);

const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 300);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(container.clientWidth, container.clientHeight);
container.appendChild(renderer.domElement);

const labelRenderer = new CSS2DRenderer();
labelRenderer.setSize(container.clientWidth, container.clientHeight);
labelRenderer.domElement.style.position = 'absolute';
labelRenderer.domElement.style.top = '0';
labelRenderer.domElement.style.pointerEvents = 'none';
container.appendChild(labelRenderer.domElement);

// Post-processing: bloom makes the selection glow (emission, not a mesh).
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(container.clientWidth, container.clientHeight),
  BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD
);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

scene.add(new THREE.AmbientLight(0xffffff, 0.5));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.4);
dirLight.position.set(6, 12, 6);
scene.add(dirLight);

scene.add(new THREE.GridHelper(RANGE * 2.4, 24, 0x335577, 0x1c2631));
scene.add(new THREE.AxesHelper(1.4));

function makeLabel(text) {
  const el = document.createElement('div');
  el.className = 'object-label';
  el.textContent = text;
  return el;
}

// Two-line label: name + live coordinates, styled as a button with a tail.
function makeObjectLabel(name) {
  const wrap = document.createElement('div');
  wrap.className = 'object-label-wrap';
  const el = document.createElement('div');
  el.className = 'object-label';
  const titleRow = document.createElement('div');
  titleRow.className = 'label-title';
  const icon = document.createElement('span');
  icon.className = 'speaker-icon';
  icon.textContent = '🔊';
  icon.style.display = 'none';
  const nameEl = document.createElement('span');
  nameEl.className = 'label-name';
  nameEl.textContent = name;
  titleRow.append(icon, nameEl);
  const coordsEl = document.createElement('div');
  coordsEl.className = 'label-coords';
  coordsEl.textContent = '';
  el.append(titleRow, coordsEl);
  wrap.appendChild(el);
  return { wrap, el, nameEl, coordsEl, icon };
}

const listenerGroup = new THREE.Group();
const listener = new THREE.Mesh(
  new THREE.SphereGeometry(0.043, 12, 8),
  new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true })
);
const listenerCone = new THREE.Mesh(
  new THREE.ConeGeometry(0.073, 0.183, 10),
  new THREE.MeshBasicMaterial({ color: 0x9ec7ff, wireframe: true })
);
listenerCone.rotation.x = -Math.PI / 2; // point +Z (front)
listenerCone.position.z = 0.117;
const listenerLabel = new CSS2DObject(makeLabel('Listener'));
listenerLabel.position.set(0, 0.15, 0);
listenerGroup.add(listener, listenerCone, listenerLabel);
scene.add(listenerGroup);

// ---------------------------------------------------------------------------
// Coordinate mapping
// ---------------------------------------------------------------------------
function toWorld(x, y, z) {
  return new THREE.Vector3(-(x - 0.5) * RANGE, (y - 0.5) * RANGE, (z - 0.5) * RANGE);
}

function normDistance(x, y, z) {
  const dx = x - 0.5, dy = y - 0.5, dz = z - 0.5;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function scaleFromWidth(w) {
  return WIDTH_SCALE_MIN + (WIDTH_SCALE_MAX - WIDTH_SCALE_MIN) * (Number.isFinite(w) ? w : DEFAULT_WIDTH);
}

function formatMeters(v) {
  const s = String(Math.round(v * 10) / 10);
  return s.endsWith('.0') ? s.slice(0, -2) : s;
}

function coordToMeters(c) {
  return formatMeters((c - 0.5) * DISTANCE_SCALE) + 'm';
}

function formatCoords(x, y, z) {
  return `${coordToMeters(x)}  ${coordToMeters(y)}  ${coordToMeters(z)}`;
}

// Scene-space position -> normalized (0..1). x is flipped to match toWorld.
function sceneToNorm(v) {
  return { x: -v.x / RANGE + 0.5, y: v.y / RANGE + 0.5, z: v.z / RANGE + 0.5 };
}

// Scene-space position -> meters label (matches where the pawn actually renders).
function formatSceneCoords(v) {
  const n = sceneToNorm(v);
  return formatCoords(n.x, n.y, n.z);
}

// ---------------------------------------------------------------------------
// Custom orbit: yaw (left drag) + full orbit (middle drag) + zoom (wheel)
// ---------------------------------------------------------------------------
const TARGET = new THREE.Vector3(0, 0, 0);
const orbit = { theta: Math.PI / 4, phi: Math.PI / 3.2, radius: 18 };

function updateCamera() {
  const sinPhi = Math.sin(orbit.phi);
  camera.position.set(
    TARGET.x + orbit.radius * sinPhi * Math.sin(orbit.theta),
    TARGET.y + orbit.radius * Math.cos(orbit.phi),
    TARGET.z + orbit.radius * sinPhi * Math.cos(orbit.theta)
  );
  camera.lookAt(TARGET);
}

const PRESETS = {
  front: { theta: 0, phi: Math.PI / 2, radius: 16 },
  top: { theta: 0, phi: 0.02, radius: 22 },
  side: { theta: Math.PI / 2, phi: Math.PI / 2, radius: 16 },
  iso: { theta: Math.PI / 4, phi: Math.PI / 4, radius: 20 },
  reset: { theta: Math.PI / 4, phi: Math.PI / 3.2, radius: 18 }
};

document.querySelectorAll('#presets button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = PRESETS[btn.dataset.preset];
    if (p) { Object.assign(orbit, p); updateCamera(); }
  });
});

// ---------------------------------------------------------------------------
// Trails
// ---------------------------------------------------------------------------
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

function makeTrail(color) {
  const positions = new Float32Array(TRAIL_LEN * 3);
  const colors = new Float32Array(TRAIL_LEN * 3);
  const alphas = new Float32Array(TRAIL_LEN);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));
  geometry.setDrawRange(0, 0);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 color;
      attribute float alpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = color;
        vAlpha = alpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(vColor * vAlpha, vAlpha);
      }
    `
  });
  const line = new THREE.Line(geometry, material);
  line.frustumCulled = false;
  return { line, geometry, positions, colors, alphas, color };
}

function pushTrail(obj, now) {
  const t0 = now !== undefined ? now : performance.now();
  const n = obj.history.length;
  const { positions, colors, alphas, geometry, color } = obj.trail;
  geometry.setDrawRange(0, n);
  for (let i = 0; i < n; i++) {
    const h = obj.history[i];
    positions[i * 3] = h.p.x;
    positions[i * 3 + 1] = h.p.y;
    positions[i * 3 + 2] = h.p.z;
    const age = t0 - h.t; // seconds since this point was recorded
    alphas[i] = TRAIL_HEAD_OPACITY * clamp01(1 - age / TRAIL_MAX_AGE);
    // Glowing head: push the most recent points toward white (additive = glow).
    let r = color.r, g = color.g, b = color.b;
    if (age < TRAIL_GLOW_AGE) {
      const glow = 1 - age / TRAIL_GLOW_AGE; // 1 at head -> 0 at glow edge
      const mix = glow * 0.75;
      r += (1 - r) * mix;
      g += (1 - g) * mix;
      b += (1 - b) * mix;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geometry.attributes.position.needsUpdate = true;
  geometry.attributes.color.needsUpdate = true;
  geometry.attributes.alpha.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Object management
// ---------------------------------------------------------------------------
function ballRadius(width) {
  return MARKER_R * scaleFromWidth(width);
}

// ---------------------------------------------------------------------------
// Display shapes: human / ball / x (per-object, persisted as an override)
// ---------------------------------------------------------------------------
let xTexture = null;
function getXTexture() {
  if (xTexture) return xTexture;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  const pad = 14;
  ctx.beginPath();
  ctx.moveTo(pad, pad); ctx.lineTo(size - pad, size - pad);
  ctx.moveTo(size - pad, pad); ctx.lineTo(pad, size - pad);
  ctx.stroke();
  xTexture = new THREE.CanvasTexture(canvas);
  return xTexture;
}

// Returns { group, meshes, materials } for a display type.
function buildShape(display, color) {
  if (display === 'human') {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.1 });
    const head = new THREE.Mesh(new THREE.SphereGeometry(MARKER_R * 0.5, 16, 12), mat);
    head.position.y = MARKER_R * 1.5;
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(MARKER_R * 0.4, MARKER_R * 0.7, 8, 16), mat);
    body.position.y = MARKER_R * 0.2;
    group.add(head, body);
    return { group, meshes: [head, body], materials: [mat] };
  }
  if (display === 'x') {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getXTexture(), color, transparent: true, depthWrite: false
    }));
    sprite.scale.set(MARKER_R * 2.6, MARKER_R * 2.6, 1);
    return { group: sprite, meshes: [sprite], materials: [sprite.material] };
  }
  // ball (default) — fully opaque
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_R, 24, 16),
    new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.1 })
  );
  return { group: mesh, meshes: [mesh], materials: [mesh.material] };
}

function setShapeColor(obj, color) {
  for (const m of obj.materials) m.color.set(color);
}

function setShapeOpacity(obj, opacity) {
  for (const m of obj.materials) { m.opacity = opacity; m.transparent = opacity < 1; }
}

// Recompute the pawn's opacity from its dimmed + stale flags (dim wins).
function refreshOpacity(obj) {
  let op = 1.0;
  if (obj.dimmed) op = DIM_OPACITY;
  else if (obj.stale) op = STALE_OPACITY;
  setShapeOpacity(obj, op);
}

// Emissive-based selection glow (bloom) + subtle hover highlight. Materials that
// can't emit ('x' sprite) are brightened past 1.0 instead, which blooms too.
function applyHighlight(obj) {
  const isSel = selected.has(obj.id);
  const isHover = !isSel && hovered === obj;
  for (const m of obj.materials) {
    if (m.emissive !== undefined) {
      if (isSel) {
        m.emissive.copy(obj.color); // glow matches the pawn color
        m.emissiveIntensity = SELECT_EMISSIVE_INTENSITY;
      } else if (isHover) {
        m.emissive.setHex(HOVER_EMISSIVE);
        m.emissiveIntensity = 1.0;
      } else {
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0;
      }
    } else if (m.isSpriteMaterial) {
      if (isSel) m.color.copy(obj.color).multiplyScalar(SELECT_EMISSIVE_INTENSITY);
      else m.color.copy(obj.color);
    }
  }
}

function setObjectDisplay(obj, display) {
  if (!DISPLAYS.includes(display) || display === obj.display) return;
  obj.display = display;
  obj.mesh.remove(obj.shape);
  for (const m of obj.meshes) m.geometry.dispose();
  for (const mat of obj.materials) mat.dispose();
  const shape = buildShape(display, obj.color);
  shape.group.userData.id = obj.id;
  for (const m of shape.meshes) m.userData.id = obj.id;
  obj.shape = shape.group;
  obj.meshes = shape.meshes;
  obj.materials = shape.materials;
  obj.mesh.add(shape.group);
  refreshOpacity(obj);
  applyHighlight(obj);
}

function setStale(obj, stale) {
  if (obj.stale === stale) return;
  obj.stale = stale;
  refreshOpacity(obj);
  obj.labelEl.classList.toggle('stale-label', stale);
  const it = legendItems.get(obj.id);
  if (it) it.li.classList.toggle('legend-stale', stale);
}

function setSpeaking(obj, speaking) {
  if (obj.icon) obj.icon.style.display = speaking ? 'inline' : 'none';
}

function placeLabel(obj) {
  obj.label.position.set(
    obj.mesh.position.x,
    obj.mesh.position.y + ballRadius(obj.width) + 0.15,
    obj.mesh.position.z
  );
}

function applyWidth(obj) {
  obj.mesh.scale.setScalar(scaleFromWidth(obj.width));
  placeLabel(obj);
}

function applyHidden(obj) {
  obj.mesh.visible = !obj.hidden;
  obj.trail.line.visible = !obj.hidden;
  obj.label.visible = !obj.hidden;
  const it = legendItems.get(obj.id);
  if (it) {
    it.toggle.checked = !obj.hidden;
    it.li.classList.toggle('legend-hidden', obj.hidden);
  }
}

function addObject(id, data) {
  const color = new THREE.Color(data.color || '#ffffff');
  const world = toWorld(data.x, data.y, data.z);
  const display = DISPLAYS.includes(data.display) ? data.display : 'ball';

  const root = new THREE.Group();
  root.position.copy(world);
  const shape = buildShape(display, color);
  shape.group.userData.id = id;
  for (const m of shape.meshes) m.userData.id = id;
  root.add(shape.group);

  const { wrap, el: labelEl, nameEl, coordsEl, icon } = makeObjectLabel(data.label || id);
  coordsEl.textContent = formatCoords(data.x, data.y, data.z);
  const label = new CSS2DObject(wrap);

  const trail = makeTrail(color);

  const obj = {
    id, mesh: root, shape: shape.group, meshes: shape.meshes, materials: shape.materials,
    label, labelEl, nameEl, coordsEl, icon, trail, color, display,
    history: [{ p: world.clone(), t: performance.now() }],
    status: data.status || 'dynamic',
    offset: data.offset || { x: 0.5, y: 0.5, z: 0.5 },
    dearVR: { x: data.x, y: data.y, z: data.z },  // live dearVR (normalized)
    worldPos: null,                                // world position (normalized), from the relay
    stale: false,
    dimmed: false,
    hidden: !!data.hidden,
    width: Number.isFinite(data.width) ? data.width : DEFAULT_WIDTH
  };

  scene.add(root);
  scene.add(trail.line);
  scene.add(label);
  objects.set(id, obj);

  applyWidth(obj);
  applyHidden(obj);
  setStale(obj, !!data.stale);
  setSpeaking(obj, !!data.speaking);
  pushTrail(obj);
  return obj;
}

function updateObject(id, x, y, z, stale, width) {
  const obj = objects.get(id);
  if (!obj) return;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

  obj.dearVR = { x, y, z };

  if (Number.isFinite(width) && width !== obj.width) {
    obj.width = width;
    obj.mesh.scale.setScalar(scaleFromWidth(width));
  }

  const renderPos = reposition(obj);
  obj.history.push({ p: renderPos, t: performance.now() });
  if (obj.history.length > TRAIL_LEN) obj.history.shift();
  pushTrail(obj);
  setStale(obj, !!stale);
  updateLegendItem(obj, x, y, z);
}

// The scene-space position an object should render at, depending on the view.
function renderVector(obj) {
  if (viewMode === 'world' && obj.worldPos) {
    return toWorld(obj.worldPos.x, obj.worldPos.y, obj.worldPos.z);
  }
  return toWorld(obj.dearVR.x, obj.dearVR.y, obj.dearVR.z);
}

function reposition(obj) {
  const v = renderVector(obj);
  obj.mesh.position.copy(v);
  placeLabel(obj);
  obj.coordsEl.textContent = formatSceneCoords(v); // label matches the rendered pawn
  return v;
}

function removeObject(id) {
  const obj = objects.get(id);
  if (!obj) return;
  scene.remove(obj.mesh);
  scene.remove(obj.trail.line);
  scene.remove(obj.label);
  for (const m of obj.meshes) m.geometry.dispose();
  for (const mat of obj.materials) mat.dispose();
  obj.trail.geometry.dispose();
  obj.trail.line.material.dispose();
  objects.delete(id);
  selected.delete(id);
  removeLegendItem(id);
}

// ---------------------------------------------------------------------------
// Listener marker
// ---------------------------------------------------------------------------

// World / Listener view (D35/D36). World = listener moves, objects fixed.
let viewMode = 'world';
let worldListener = null;      // {x,y,z} — the listener's current authored position
let listenerTrackPos = null;   // {x,y,z} — the Listener track's position (snapshot fallback)
let listenerForward = null;    // [x,y,z] — listener facing (world-space forward)

// Concentric distance rings (centered on the listener, on the ground plane).
const distanceRings = new THREE.Group();
scene.add(distanceRings);

function buildDistanceRings() {
  for (const d of RING_DISTANCES) {
    const r = d * RANGE; // scene units
    const points = [];
    const N = 96;
    const halfGap = 0.14; // angular half-gap (radians) where the label interrupts the line
    const a0 = halfGap;
    const a1 = Math.PI * 2 - halfGap;
    for (let i = 0; i <= N; i++) {
      const a = a0 + (a1 - a0) * (i / N);
      points.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: 0x3a5a80, transparent: true, opacity: 0.4 });
    distanceRings.add(new THREE.Line(geo, mat));

    const el = document.createElement('div');
    el.className = 'ring-label';
    el.textContent = formatMeters(d * DISTANCE_SCALE) + 'm';
    const label = new CSS2DObject(el);
    label.position.set(r, 0, 0);
    distanceRings.add(label);
  }
}
buildDistanceRings();

function positionListenerMarker(x, y, z) {
  const v = toWorld(x, y, z);
  listenerGroup.position.copy(v);
  distanceRings.position.set(v.x, 0, v.z); // rings stay on the ground plane
}

function orientListener(forward) {
  if (forward && forward.length === 3) {
    const fwd = new THREE.Vector3(-forward[0], forward[1], forward[2]); // x flipped to match toWorld
    if (fwd.lengthSq() > 1e-9) {
      listenerGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), fwd.normalize());
      return;
    }
  }
  listenerGroup.quaternion.identity();
}

function applyView() {
  // Reposition objects for the active view (world vs. dearVR/listener space).
  for (const obj of objects.values()) reposition(obj);
  // Listener marker.
  if (viewMode === 'world') {
    if (worldListener) positionListenerMarker(worldListener.x, worldListener.y, worldListener.z);
    else if (listenerTrackPos) positionListenerMarker(listenerTrackPos.x, listenerTrackPos.y, listenerTrackPos.z);
    else positionListenerMarker(0.5, 0.5, 0.5);
    orientListener(listenerForward);
  } else {
    // DearVR/listener view: listener at the origin, facing +Z.
    positionListenerMarker(0.5, 0.5, 0.5);
    orientListener(null);
  }
}

// controls
const offsetX = document.getElementById('offset-x');
const offsetY = document.getElementById('offset-y');
const offsetZ = document.getElementById('offset-z');
const selectionInfo = document.getElementById('selection-info');

// Single-select + per-object status (fixed / dynamic / tracked-single).
const selected = new Set(); // id -> true

function selectObject(id) {
  if (id == null) {
    if (selected.size) { selected.clear(); updateSelectionUI(); }
    return;
  }
  if (selected.has(id) && selected.size === 1) {
    selected.clear(); // clicking the already-selected item deselects
  } else {
    selected.clear();
    selected.add(id);
  }
  updateSelectionUI();
}

function syncStatusButtons() {
  const statuses = new Set();
  for (const id of selected) {
    const obj = objects.get(id);
    if (obj) statuses.add(obj.status || 'fixed');
  }
  statusButtons.forEach((b) => b.classList.toggle('active', statuses.size === 1 && statuses.has(b.dataset.status)));
}

function syncOffsetControls() {
  const single = selected.size === 1 ? objects.get([...selected][0]) : null;
  const show = single && single.status === 'tracked-single';
  offsetX.disabled = !show;
  offsetY.disabled = !show;
  offsetZ.disabled = !show;
  if (show && single.offset) {
    offsetX.value = single.offset.x;
    offsetY.value = single.offset.y;
    offsetZ.value = single.offset.z;
  }
}

function updateSelectionUI() {
  for (const obj of objects.values()) {
    applyHighlight(obj);
  }
  const n = selected.size;
  if (n === 0) {
    selectionInfo.textContent = 'Click objects to select';
  } else {
    const names = [...selected].map((id) => (objects.get(id) ? objects.get(id).nameEl.textContent : id));
    selectionInfo.textContent = `${n} selected: ${names.join(', ')}`;
  }
  syncStatusButtons();
  syncOffsetControls();
  syncLegendSelection();
}

const statusButtons = document.querySelectorAll('#listener button[data-status]');
statusButtons.forEach((btn) => btn.addEventListener('click', () => {
  if (!selected.size) return;
  const status = btn.dataset.status;
  for (const id of selected) { const o = objects.get(id); if (o) o.status = status; }
  sendWs({ type: 'set-object-status', ids: [...selected], status });
  updateSelectionUI();
}));

function onOffsetChange() {
  if (selected.size !== 1) return;
  const id = [...selected][0];
  const obj = objects.get(id);
  if (!obj || obj.status !== 'tracked-single') return;
  const offset = { x: parseFloat(offsetX.value), y: parseFloat(offsetY.value), z: parseFloat(offsetZ.value) };
  obj.offset = offset;
  sendWs({ type: 'set-object-offset', id, offset });
}
offsetX.addEventListener('input', onOffsetChange);
offsetY.addEventListener('input', onOffsetChange);
offsetZ.addEventListener('input', onOffsetChange);

const applyBtn = document.getElementById('apply-btn');
const bakeRangeEl = document.getElementById('bake-range');
const bakeStatus = document.getElementById('bake-status');
const unbakeBtn = document.getElementById('unbake-btn');
const bakedWarning = document.getElementById('baked-warning');
let baked = false;

function syncBaked() {
  applyBtn.disabled = baked;
  unbakeBtn.classList.toggle('hidden', !baked);
  bakedWarning.classList.toggle('hidden', !baked);
}

applyBtn.addEventListener('click', () => {
  sendWs({ type: 'apply', range: bakeRangeEl.value });
  bakeStatus.textContent = 'bake written — run dearvr-writeback.lua in Reaper';
});

unbakeBtn.addEventListener('click', () => {
  sendWs({ type: 'mark-unbaked' });
  bakeStatus.textContent = 're-bake enabled';
});

const resetBtn = document.getElementById('reset-btn');
resetBtn.addEventListener('click', () => {
  sendWs({ type: 'reset-scene' });
  bakeStatus.textContent = 'scene reset';
});
syncBaked();

const viewButtons = document.querySelectorAll('#listener .view-modes button');
viewButtons.forEach((btn) => btn.addEventListener('click', () => {
  viewButtons.forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  viewMode = btn.dataset.view;
  clearTrails(); // trails are in a different coordinate space now
  applyView();
}));

// ---------------------------------------------------------------------------
// Legend (with per-object show/hide toggle)
// ---------------------------------------------------------------------------
const legendList = document.getElementById('legend-list');
const legendItems = new Map(); // id -> { li, toggle, swatch, name, pos }

function addLegendItem(id, data) {
  const li = document.createElement('li');

  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.className = 'toggle';
  toggle.checked = !data.hidden;
  toggle.title = 'show / hide';
  toggle.addEventListener('change', () => {
    const hidden = !toggle.checked;
    const obj = objects.get(id);
    if (obj) { obj.hidden = hidden; applyHidden(obj); } // apply immediately
    sendOverride(id, { hidden });
  });
  toggle.addEventListener('click', (e) => e.stopPropagation());

  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = data.color || '#fff';

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = data.label || id;
  bindNameTooltip(name);

  const pos = document.createElement('span');
  pos.className = 'pos';
  pos.textContent = '';

  const status = document.createElement('span');
  status.className = 'status';
  const st0 = data.status || 'fixed';
  status.textContent = statusLetter(st0);
  status.dataset.status = st0;
  status.title = st0;

  // Display shape picker (human / ball / x).
  const pick = document.createElement('span');
  pick.className = 'display-pick';
  const btns = {};
  for (const d of DISPLAYS) {
    const b = document.createElement('button');
    b.dataset.display = d;
    b.title = d;
    b.textContent = d === 'human' ? '👤' : d === 'ball' ? '●' : '✕';
    b.classList.toggle('active', (data.display || 'ball') === d);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const obj = objects.get(id);
      if (obj) setObjectDisplay(obj, d);
      for (const bb of Object.values(btns)) bb.classList.toggle('active', bb.dataset.display === d);
      sendOverride(id, { display: d });
    });
    btns[d] = b;
    pick.appendChild(b);
  }

  li.append(toggle, swatch, name, pos, status, pick);
  li.addEventListener('click', () => selectObject(id));
  legendList.appendChild(li);
  legendItems.set(id, { li, toggle, swatch, name, pos, status, pick, btns });
  applyFilter();
}

function updateLegendDisplay(id, display) {
  const it = legendItems.get(id);
  if (!it || !it.btns) return;
  for (const [d, b] of Object.entries(it.btns)) b.classList.toggle('active', d === display);
}

function syncLegendSelection() {
  for (const [id, it] of legendItems) {
    it.li.classList.toggle('legend-selected', selected.has(id));
  }
}

function statusLetter(status) {
  return status === 'dynamic' ? 'D' : status === 'tracked-single' ? 'T' : 'F';
}

function updateLegendStatus(id, status) {
  const it = legendItems.get(id);
  if (it) { it.status.textContent = statusLetter(status); it.status.dataset.status = status; it.status.title = status; }
}

function updateLegendItem(obj, x, y, z) {
  const it = legendItems.get(obj.id);
  if (!it) return;
  it.pos.textContent = formatCoords(x, y, z);
}

function removeLegendItem(id) {
  const it = legendItems.get(id);
  if (it) { it.li.remove(); legendItems.delete(id); }
}

// ---------------------------------------------------------------------------
// Legend: full-name tooltip (only when truncated, hover / tap)
// ---------------------------------------------------------------------------
const legendEl = document.getElementById('legend');
const legendTooltip = document.createElement('div');
legendTooltip.id = 'legend-tooltip';
legendTooltip.setAttribute('role', 'tooltip');
document.body.appendChild(legendTooltip);
const isCoarsePointer = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

function nameOverflows(el) {
  return el.scrollWidth > el.clientWidth + 1;
}

function positionTooltip(el) {
  const r = el.getBoundingClientRect();
  const tw = legendTooltip.offsetWidth;
  const th = legendTooltip.offsetHeight;
  let left = r.left - tw - 10;
  if (left < 8) left = r.right + 10;
  let top = r.top + (r.height - th) / 2;
  top = Math.max(8, Math.min(window.innerHeight - th - 8, top));
  legendTooltip.style.left = `${left}px`;
  legendTooltip.style.top = `${top}px`;
}

function showNameTooltip(nameEl) {
  if (!nameOverflows(nameEl)) return;
  legendTooltip.textContent = nameEl.textContent;
  legendTooltip.classList.add('visible');
  positionTooltip(nameEl);
}

function hideNameTooltip() {
  legendTooltip.classList.remove('visible');
}

function bindNameTooltip(nameEl) {
  if (isCoarsePointer) {
    // Mobile: tap to show, subsequent tap to hide.
    nameEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (legendTooltip.classList.contains('visible') && legendTooltip.textContent === nameEl.textContent) {
        hideNameTooltip();
      } else {
        showNameTooltip(nameEl);
      }
    });
  } else {
    nameEl.addEventListener('mouseenter', () => showNameTooltip(nameEl));
    nameEl.addEventListener('mouseleave', hideNameTooltip);
  }
}

// Hide the tooltip if the legend scrolls or the window scrolls under it.
window.addEventListener('scroll', hideNameTooltip, true);

// ---------------------------------------------------------------------------
// Legend: text filter (debounced 300 ms)
// ---------------------------------------------------------------------------
const filterToggle = document.getElementById('filter-toggle');
const filterInput = document.getElementById('filter-input');
const legendFilter = document.getElementById('legend-filter');
let filterQuery = '';
let filterTimer = null;

function applyFilter() {
  const q = filterQuery.trim().toLowerCase();
  for (const [id, it] of legendItems) {
    const label = (it.name.textContent || '').toLowerCase();
    const match = !q || label.includes(q);
    it.li.classList.toggle('filtered-out', !match);
    const obj = objects.get(id);
    if (obj) { obj.dimmed = !match; refreshOpacity(obj); }
  }
}

function closeFilter() {
  legendFilter.classList.remove('open');
  legendEl.classList.remove('filtering');
  filterToggle.setAttribute('aria-expanded', 'false');
}

filterToggle.addEventListener('click', () => {
  const open = legendFilter.classList.toggle('open');
  legendEl.classList.toggle('filtering', open);
  filterToggle.setAttribute('aria-expanded', String(open));
  if (open) {
    filterInput.focus();
  } else {
    filterInput.value = '';
    filterQuery = '';
    applyFilter();
  }
});

filterInput.addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    filterQuery = filterInput.value;
    applyFilter();
  }, 300);
});

filterInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeFilter();
    filterInput.value = '';
    filterQuery = '';
    applyFilter();
    filterInput.blur();
  }
});

// ---------------------------------------------------------------------------
// Hover + readout
// ---------------------------------------------------------------------------
const readout = document.getElementById('readout');
const readoutLabel = document.getElementById('readout-label');
const readoutCoords = document.getElementById('readout-coords');
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let hovered = null;

function setHover(obj) {
  if (hovered === obj) return;
  const prev = hovered;
  hovered = obj;
  if (prev) applyHighlight(prev);
  if (obj) applyHighlight(obj);
}

function pickHover(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const meshes = [];
  for (const o of objects.values()) if (o.mesh.visible) for (const m of o.meshes) meshes.push(m);
  const hits = raycaster.intersectObjects(meshes, false);
  return hits.length ? objects.get(hits[0].object.userData.id) : null;
}

function updateReadout(obj) {
  if (!obj) { readout.classList.add('hidden'); setHover(null); return; }
  const n = sceneToNorm(obj.mesh.position);
  readoutLabel.textContent = obj.nameEl.textContent;
  readoutCoords.innerHTML =
    `X&nbsp; ${coordToMeters(n.x)}<br>` +
    `Y&nbsp; ${coordToMeters(n.y)}<br>` +
    `Z&nbsp; ${coordToMeters(n.z)}<br>` +
    `dist ${formatMeters(normDistance(n.x, n.y, n.z) * DISTANCE_SCALE)}m`;
  readout.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// WebSocket
// ---------------------------------------------------------------------------
const statusEl = document.getElementById('status');
const transportEl = document.getElementById('transport');
const reconnectEl = document.getElementById('reconnect');
let ws = null;
let retryMs = 250;

function setStatus(state, text) {
  statusEl.textContent = text;
  statusEl.classList.toggle('ok', state === 'ok');
  statusEl.classList.toggle('bad', state === 'bad');
}

function sendWs(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function sendOverride(id, patch) {
  sendWs({ type: 'setOverride', id, ...patch });
  sendWs({ type: 'saveConfig' });
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);

  ws.onopen = () => {
    retryMs = 250;
    reconnectEl.classList.add('hidden');
    setStatus('ok', 'connected');
  };

  ws.onmessage = (e) => {
    let m;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (m.type === 'snapshot') handleSnapshot(m);
    else if (m.type === 'update') handleUpdate(m);
    else if (m.type === 'object') handleObject(m);
    else if (m.type === 'object-status') handleObjectStatus(m);
    else if (m.type === 'object-offset') handleObjectOffset(m);
    else if (m.type === 'bridge') handleBridge(m);
    else if (m.type === 'preview') handlePreview(m);
    else if (m.type === 'bake-status') handleBakeStatus(m);
    else if (m.type === 'baked') handleBaked(m);
    else if (m.type === 'bake-blocked') handleBakeBlocked();
    else if (m.type === 'scene-reset') handleSceneReset(m);
  };

  ws.onclose = () => {
    setStatus('bad', 'disconnected');
    transportEl.classList.add('hidden');
    reconnectEl.classList.remove('hidden');
    scheduleReconnect();
  };

  ws.onerror = () => ws.close();
}

function scheduleReconnect() {
  const delay = retryMs;
  retryMs = Math.min(retryMs * 2, 8000);
  setTimeout(connect, delay);
}

function handleSnapshot(m) {
  const ids = new Set();
  for (const [id, data] of Object.entries(m.objects || {})) {
    ids.add(id);
    let obj = objects.get(id);
    if (!obj) {
      obj = addObject(id, data);
      addLegendItem(id, data);
    } else {
      if (data.color !== undefined) obj.color = new THREE.Color(data.color);
      if (data.label !== undefined && obj.nameEl.textContent !== data.label) obj.nameEl.textContent = data.label;
      obj.hidden = !!data.hidden;
      applyHidden(obj);
      if (data.speaking !== undefined) setSpeaking(obj, !!data.speaking);
      if (data.status !== undefined) { obj.status = data.status; updateLegendStatus(id, data.status); }
      if (data.offset !== undefined) obj.offset = data.offset;
      if (data.display !== undefined && data.display !== obj.display) {
        setObjectDisplay(obj, data.display);
        updateLegendDisplay(id, data.display);
      }
    }
    updateObject(id, data.x, data.y, data.z, data.stale, data.width);
  }
  for (const id of [...objects.keys()]) {
    if (!ids.has(id)) removeObject(id);
  }
  if (m.listener && Number.isFinite(m.listener.x)) {
    listenerTrackPos = { x: m.listener.x, y: m.listener.y, z: m.listener.z };
  } else {
    listenerTrackPos = null;
  }
  if (m.baked !== undefined) { baked = !!m.baked; syncBaked(); }
  applyView();
  handleBridge(m.bridge);
}

function handleUpdate(m) {
  if (m && m.id) {
    updateObject(m.id, m.x, m.y, m.z, m.stale, m.width);
    if (m.speaking !== undefined) {
      const obj = objects.get(m.id);
      if (obj) setSpeaking(obj, !!m.speaking);
    }
  }
}

function handleObject(m) {
  if (!m || !m.id) return;
  const obj = objects.get(m.id);
  const it = legendItems.get(m.id);
  if (m.label !== undefined) {
    if (obj) obj.nameEl.textContent = m.label;
    if (it) { it.name.textContent = m.label; applyFilter(); }
  }
  if (m.color !== undefined) {
    const c = new THREE.Color(m.color);
    if (obj) { obj.color = c; setShapeColor(obj, c); obj.trail.color.copy(c); applyHighlight(obj); }
    if (it) it.swatch.style.background = m.color;
  }
  if (m.hidden !== undefined && obj) {
    obj.hidden = !!m.hidden;
    applyHidden(obj);
  }
  if (m.display !== undefined && obj) {
    setObjectDisplay(obj, m.display);
    updateLegendDisplay(id, m.display);
  }
}

function handleObjectStatus(m) {
  const ids = Array.isArray(m.ids) ? m.ids : [];
  for (const id of ids) {
    const obj = objects.get(id);
    if (obj) {
      obj.status = m.status;
      if (m.offsets && m.offsets[id]) obj.offset = m.offsets[id];
    }
    updateLegendStatus(id, m.status);
  }
  syncStatusButtons();
  syncOffsetControls();
}

function handleObjectOffset(m) {
  const obj = objects.get(m.id);
  if (obj && m.offset) obj.offset = m.offset;
  syncOffsetControls();
}

let prevPlayhead = null;

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function clearTrails() {
  const now = performance.now();
  for (const obj of objects.values()) {
    obj.history.length = 0;
    obj.history.push({ p: obj.mesh.position.clone(), t: now });
    pushTrail(obj, now);
  }
}

function handleBridge(b) {
  if (!b) return;
  if (b.online === false) {
    setStatus('bad', 'bridge offline');
  } else if (ws && ws.readyState === 1) {
    setStatus('ok', 'connected');
  }
  if (b.playhead !== undefined && Number.isFinite(b.playhead)) {
    if (prevPlayhead !== null) {
      const dt = b.playhead - prevPlayhead;
      if (dt < -0.05 || dt > 1.0) clearTrails(); // rewind or forward seek/scrub
    }
    prevPlayhead = b.playhead;
    const label = b.transport === 1 ? 'playing ' : '';
    transportEl.textContent = label + formatTime(b.playhead);
    transportEl.classList.remove('hidden');
  }
}

function handlePreview(m) {
  worldListener = (m.listenerPos && m.listenerPos.length === 3)
    ? { x: m.listenerPos[0], y: m.listenerPos[1], z: m.listenerPos[2] }
    : null;
  listenerForward = (m.listenerForward && m.listenerForward.length === 3) ? m.listenerForward : null;
  const wmap = m.worldObjects || {};
  for (const obj of objects.values()) {
    const w = wmap[obj.id];
    obj.worldPos = w ? { x: w.x, y: w.y, z: w.z } : null;
  }
  applyView();
}

function handleBakeStatus(m) {
  baked = true;
  syncBaked();
  bakeStatus.textContent = `command #${m.commandId} — ${m.objectCount} object(s). Run dearvr-writeback.lua in Reaper.`;
}

function handleBaked(m) {
  baked = !!m.baked;
  syncBaked();
}

function handleBakeBlocked() {
  baked = true;
  syncBaked();
  bakeStatus.textContent = 'blocked — undo (Ctrl-Z) in Reaper, then allow re-bake';
}

function handleSceneReset() {
  worldListener = null;
  listenerForward = null;
  for (const obj of objects.values()) {
    obj.worldPos = null;
    obj.status = 'dynamic';
    obj.offset = { x: 0.5, y: 0.5, z: 0.5 };
    updateLegendStatus(obj.id, 'dynamic');
  }
  baked = false;
  syncBaked();
  viewMode = 'world';
  viewButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === 'world'));
  selected.clear();
  updateSelectionUI();
  applyView();
}

// ---------------------------------------------------------------------------
// Input: left drag = yaw · middle drag = full orbit · wheel = zoom · hover
// ---------------------------------------------------------------------------
let dragging = false;
let orbiting = false;
let lastX = 0;
let lastY = 0;
let pointerStartX = 0;
let pointerStartY = 0;
let pointerMoved = false;

renderer.domElement.addEventListener('pointerdown', (e) => {
  lastX = e.clientX;
  lastY = e.clientY;
  pointerStartX = e.clientX;
  pointerStartY = e.clientY;
  pointerMoved = false;
  if (e.button === 1) {
    orbiting = true;
    e.preventDefault();
  } else if (e.button === 0) {
    dragging = true;
  }
  renderer.domElement.setPointerCapture(e.pointerId);
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (Math.abs(e.clientX - pointerStartX) > 4 || Math.abs(e.clientY - pointerStartY) > 4) pointerMoved = true;
  if (orbiting) {
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    orbit.theta -= dx * 0.005;
    orbit.phi -= dy * 0.005;
    orbit.phi = Math.max(0.05, Math.min(Math.PI - 0.05, orbit.phi));
    updateCamera();
    return;
  }
  if (dragging) {
    const dx = e.clientX - lastX;
    lastX = e.clientX;
    lastY = e.clientY;
    orbit.phi = Math.PI / 2; // yaw only
    orbit.theta -= dx * 0.005;
    updateCamera();
    return;
  }
  const h = pickHover(e.clientX, e.clientY);
  setHover(h);
  updateReadout(h);
});

renderer.domElement.addEventListener('pointerup', (e) => {
  const wasClick = e.button === 0 && !pointerMoved;
  dragging = false;
  orbiting = false;
  renderer.domElement.releasePointerCapture(e.pointerId);
  if (wasClick) {
    const hit = pickHover(e.clientX, e.clientY);
    selectObject(hit ? hit.id : null);
  }
});

renderer.domElement.addEventListener('pointerleave', () => {
  if (!dragging && !orbiting) { setHover(null); updateReadout(null); }
});

renderer.domElement.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
window.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });

renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  orbit.radius *= e.deltaY > 0 ? 1.08 : 0.92;
  orbit.radius = Math.max(1.2, Math.min(60, orbit.radius));
  updateCamera();
}, { passive: false });

window.addEventListener('resize', () => {
  camera.aspect = container.clientWidth / container.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(container.clientWidth, container.clientHeight);
  composer.setSize(container.clientWidth, container.clientHeight);
  labelRenderer.setSize(container.clientWidth, container.clientHeight);
});

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
updateCamera();
connect();

// Prevent label overlap: measure screen rects and stack labels upward.
let lastLabelLayout = 0;
const LABEL_GAP = 4; // px gap between stacked labels

function layoutLabels() {
  const now = performance.now();
  if (now - lastLabelLayout < 120) return; // ~8 Hz
  lastLabelLayout = now;

  const items = [];
  for (const obj of objects.values()) {
    if (obj.hidden || !obj.labelEl) continue;
    obj.labelEl.style.transform = 'translate(-50%, 0)'; // reset to natural position
    const r = obj.labelEl.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    items.push({ obj, left: r.left, right: r.right, top: r.top, height: r.height });
  }

  items.sort((a, b) => a.top - b.top);

  const placed = [];
  for (const it of items) {
    let top = it.top;
    for (const p of placed) {
      if (it.left < p.right && it.right > p.left) { // horizontal overlap
        if (top < p.top + p.height + LABEL_GAP && top + it.height > p.top) { // vertical overlap
          top = Math.min(top, p.top - it.height - LABEL_GAP); // push up
        }
      }
    }
    const dy = top - it.top;
    it.obj.labelEl.style.transform = dy < -0.5
      ? 'translate(-50%, ' + dy.toFixed(1) + 'px)'
      : 'translate(-50%, 0)';
    placed.push({ ...it, top });
  }
}

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  // Recompute trail fade (opacity decays with real-time age, even when frozen).
  for (const obj of objects.values()) {
    while (obj.history.length > 1 && (now - obj.history[0].t) > TRAIL_MAX_AGE) obj.history.shift();
    pushTrail(obj, now);
  }
  composer.render();
  labelRenderer.render(scene, camera);
  layoutLabels();
}
animate();
