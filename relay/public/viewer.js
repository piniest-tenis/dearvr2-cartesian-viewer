import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const RANGE = 6;          // world units from center (0.5 normalized) to edge
const TRAIL_LEN = 512;    // trail buffer capacity (points)
const TRAIL_MAX_AGE = 7;  // seconds — trail fully fades to 0 by this age
const TRAIL_GLOW_AGE = 2; // seconds — glowing head of the trail
const TRAIL_HEAD_OPACITY = 0.8; // opacity at the trail head (origin)
const MARKER_R = 0.06;    // base ball radius (scaled by Stereo Width)
const BALL_OPACITY = 0.6; // semi-opaque: see overlapping balls
const STALE_OPACITY = 0.35;
const WIDTH_SCALE_MIN = 0.55;
const WIDTH_SCALE_MAX = 2.0;
const DEFAULT_WIDTH = 0.13;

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

scene.add(new THREE.AmbientLight(0xffffff, 0.75));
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

// Two-line label: name + live coordinates.
function makeObjectLabel(name) {
  const el = document.createElement('div');
  el.className = 'object-label';
  const nameEl = document.createElement('div');
  nameEl.className = 'label-name';
  nameEl.textContent = name;
  const coordsEl = document.createElement('div');
  coordsEl.className = 'label-coords';
  coordsEl.textContent = '';
  el.append(nameEl, coordsEl);
  return { el, nameEl, coordsEl };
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
  return new THREE.Vector3((x - 0.5) * RANGE, (y - 0.5) * RANGE, (z - 0.5) * RANGE);
}

function normDistance(x, y, z) {
  const dx = x - 0.5, dy = y - 0.5, dz = z - 0.5;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function scaleFromWidth(w) {
  return WIDTH_SCALE_MIN + (WIDTH_SCALE_MAX - WIDTH_SCALE_MIN) * (Number.isFinite(w) ? w : DEFAULT_WIDTH);
}

function formatCoords(x, y, z) {
  return `${x.toFixed(2)}  ${y.toFixed(2)}  ${z.toFixed(2)}`;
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

function setStale(obj, stale) {
  if (obj.stale === stale) return;
  obj.stale = stale;
  obj.mesh.material.opacity = stale ? STALE_OPACITY : BALL_OPACITY;
  obj.labelEl.classList.toggle('stale-label', stale);
  const it = legendItems.get(obj.id);
  if (it) it.li.classList.toggle('legend-stale', stale);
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

  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_R, 24, 16),
    new THREE.MeshStandardMaterial({
      color, roughness: 0.35, metalness: 0.1,
      transparent: true, opacity: BALL_OPACITY, depthWrite: false
    })
  );
  mesh.position.copy(world);
  mesh.userData.id = id;

  const { el: labelEl, nameEl, coordsEl } = makeObjectLabel(data.label || id);
  coordsEl.textContent = formatCoords(data.x, data.y, data.z);
  const label = new CSS2DObject(labelEl);

  const trail = makeTrail(color);
  const obj = {
    id, mesh, label, labelEl, nameEl, coordsEl, trail, color,
    history: [{ p: world.clone(), t: performance.now() }],
    stale: false,
    hidden: !!data.hidden,
    width: Number.isFinite(data.width) ? data.width : DEFAULT_WIDTH
  };

  scene.add(mesh);
  scene.add(trail.line);
  scene.add(label);
  objects.set(id, obj);

  applyWidth(obj);
  applyHidden(obj);
  setStale(obj, !!data.stale);
  pushTrail(obj);
  return obj;
}

function updateObject(id, x, y, z, stale, width) {
  const obj = objects.get(id);
  if (!obj) return;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;

  const world = toWorld(x, y, z);
  obj.mesh.position.copy(world);
  obj.coordsEl.textContent = formatCoords(x, y, z);

  if (Number.isFinite(width) && width !== obj.width) {
    obj.width = width;
    obj.mesh.scale.setScalar(scaleFromWidth(width));
  }
  placeLabel(obj);

  obj.history.push({ p: world, t: performance.now() });
  if (obj.history.length > TRAIL_LEN) obj.history.shift();
  pushTrail(obj);
  setStale(obj, !!stale);
  updateLegendItem(obj, x, y, z);
}

function removeObject(id) {
  const obj = objects.get(id);
  if (!obj) return;
  scene.remove(obj.mesh);
  scene.remove(obj.trail.line);
  scene.remove(obj.label);
  obj.mesh.geometry.dispose();
  obj.mesh.material.dispose();
  obj.trail.geometry.dispose();
  obj.trail.line.material.dispose();
  objects.delete(id);
  removeLegendItem(id);
}

// ---------------------------------------------------------------------------
// Listener tracking (preview) + ghost markers
// ---------------------------------------------------------------------------
let listenerConfig = { mode: 'none', anchor: null, offset: { x: 0.5, y: 0.5, z: 0.5 }, groupMembers: [] };
const ghosts = new Map(); // id -> ghost mesh (preview position)

// World / Listener view (D35/D36). World = listener moves, objects fixed.
let viewMode = 'world';
let worldListener = null;     // {x,y,z} — derived listener world position (tracking)
let listenerTrackPos = null;  // {x,y,z} — the Listener track's authored position

function positionListenerMarker(x, y, z) {
  listenerGroup.position.copy(toWorld(x, y, z));
}

function applyView() {
  if (viewMode === 'world') {
    if (worldListener) positionListenerMarker(worldListener.x, worldListener.y, worldListener.z);
    else if (listenerTrackPos) positionListenerMarker(listenerTrackPos.x, listenerTrackPos.y, listenerTrackPos.z);
    else positionListenerMarker(0.5, 0.5, 0.5);
  } else {
    // DearVR/listener view: listener at the origin.
    positionListenerMarker(0.5, 0.5, 0.5);
  }
}

function makeGhost() {
  const ghost = new THREE.Mesh(
    new THREE.SphereGeometry(MARKER_R * 1.4, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x4da3ff, wireframe: true, transparent: true, opacity: 0.65 })
  );
  scene.add(ghost);
  return ghost;
}

function removeGhost(id) {
  const g = ghosts.get(id);
  if (g) { scene.remove(g); g.geometry.dispose(); g.material.dispose(); ghosts.delete(id); }
}

function updateGhosts(preview) {
  const active = preview.listenerConfig && preview.listenerConfig.mode && preview.listenerConfig.mode !== 'none';
  for (const id of [...ghosts.keys()]) {
    if (!active || !preview.objects || !(id in preview.objects)) removeGhost(id);
  }
  if (!active) return;
  for (const [id, pos] of Object.entries(preview.objects || {})) {
    const obj = objects.get(id);
    let g = ghosts.get(id);
    if (!g) { g = makeGhost(); ghosts.set(id, g); }
    g.position.copy(toWorld(pos.x, pos.y, pos.z));
    g.visible = !(obj && obj.hidden);
  }
}

// controls
const listenerModeButtons = document.querySelectorAll('#listener .modes button');
const anchorSelect = document.getElementById('anchor-select');
const offsetX = document.getElementById('offset-x');
const offsetY = document.getElementById('offset-y');
const offsetZ = document.getElementById('offset-z');

function sendListener(patch) {
  Object.assign(listenerConfig, patch);
  sendWs({ type: 'setListener', ...patch });
}

listenerModeButtons.forEach((btn) => btn.addEventListener('click', () => {
  listenerModeButtons.forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  sendListener({ mode: btn.dataset.mode });
}));

anchorSelect.addEventListener('change', () => sendListener({ anchor: anchorSelect.value || null }));

function onOffsetChange() {
  sendListener({ offset: { x: parseFloat(offsetX.value), y: parseFloat(offsetY.value), z: parseFloat(offsetZ.value) } });
}
offsetX.addEventListener('input', onOffsetChange);
offsetY.addEventListener('input', onOffsetChange);
offsetZ.addEventListener('input', onOffsetChange);

const applyBtn = document.getElementById('apply-btn');
const bakeStatus = document.getElementById('bake-status');
applyBtn.addEventListener('click', () => {
  sendWs({ type: 'apply' });
  bakeStatus.textContent = 'bake written — run dearvr-writeback.lua in Reaper';
});

const resetBtn = document.getElementById('reset-btn');
resetBtn.addEventListener('click', () => {
  sendWs({ type: 'reset-scene' });
  bakeStatus.textContent = 'scene reset';
});

const viewButtons = document.querySelectorAll('#listener .view-modes button');
viewButtons.forEach((btn) => btn.addEventListener('click', () => {
  viewButtons.forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  viewMode = btn.dataset.view;
  applyView();
}));

function populateAnchorSelect(anchorId) {
  const cur = anchorSelect.value;
  anchorSelect.innerHTML = '<option value="">(none)</option>';
  for (const [id, o] of objects) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = o.labelEl.textContent;
    anchorSelect.appendChild(opt);
  }
  anchorSelect.value = (anchorId && objects.has(anchorId)) ? anchorId : (cur || '');
}

function syncListenerControls() {
  listenerModeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === listenerConfig.mode));
  if (listenerConfig.anchor) anchorSelect.value = listenerConfig.anchor;
  if (listenerConfig.offset) {
    offsetX.value = listenerConfig.offset.x;
    offsetY.value = listenerConfig.offset.y;
    offsetZ.value = listenerConfig.offset.z;
  }
}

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

  const swatch = document.createElement('span');
  swatch.className = 'swatch';
  swatch.style.background = data.color || '#fff';

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = data.label || id;

  const pos = document.createElement('span');
  pos.className = 'pos';
  pos.textContent = '';

  li.append(toggle, swatch, name, pos);
  legendList.appendChild(li);
  legendItems.set(id, { li, toggle, swatch, name, pos });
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
  if (hovered) hovered.mesh.material.emissive.setHex(0x000000);
  hovered = obj;
  if (obj) obj.mesh.material.emissive.setHex(0x335588);
}

function pickHover(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const meshes = [];
  for (const o of objects.values()) if (o.mesh.visible) meshes.push(o.mesh);
  const hits = raycaster.intersectObjects(meshes, false);
  return hits.length ? objects.get(hits[0].object.userData.id) : null;
}

function updateReadout(obj) {
  if (!obj) { readout.classList.add('hidden'); setHover(null); return; }
  const p = obj.mesh.position;
  const x = p.x / RANGE + 0.5;
  const y = p.y / RANGE + 0.5;
  const z = p.z / RANGE + 0.5;
  readoutLabel.textContent = obj.nameEl.textContent;
  readoutCoords.innerHTML =
    `X&nbsp; ${x.toFixed(3)}<br>` +
    `Y&nbsp; ${y.toFixed(3)}<br>` +
    `Z&nbsp; ${z.toFixed(3)}<br>` +
    `dist ${normDistance(x, y, z).toFixed(3)}`;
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
    else if (m.type === 'bridge') handleBridge(m);
    else if (m.type === 'preview') handlePreview(m);
    else if (m.type === 'bake-status') handleBakeStatus(m);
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
    }
    updateObject(id, data.x, data.y, data.z, data.stale, data.width);
  }
  for (const id of [...objects.keys()]) {
    if (!ids.has(id)) removeObject(id);
  }
  if (m.listenerConfig) {
    listenerConfig = m.listenerConfig;
    syncListenerControls();
    populateAnchorSelect(m.listenerConfig.anchor);
  }
  if (m.listener && Number.isFinite(m.listener.x)) {
    listenerTrackPos = { x: m.listener.x, y: m.listener.y, z: m.listener.z };
  } else {
    listenerTrackPos = null;
  }
  applyView();
  handleBridge(m.bridge);
}

function handleUpdate(m) {
  if (m && m.id) updateObject(m.id, m.x, m.y, m.z, m.stale, m.width);
}

function handleObject(m) {
  if (!m || !m.id) return;
  const obj = objects.get(m.id);
  const it = legendItems.get(m.id);
  if (m.label !== undefined) {
    if (obj) obj.nameEl.textContent = m.label;
    if (it) it.name.textContent = m.label;
  }
  if (m.color !== undefined) {
    const c = new THREE.Color(m.color);
    if (obj) { obj.color = c; obj.mesh.material.color.set(c); obj.trail.color.copy(c); }
    if (it) it.swatch.style.background = m.color;
  }
  if (m.hidden !== undefined && obj) {
    obj.hidden = !!m.hidden;
    applyHidden(obj);
  }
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
  if (m.listenerConfig) listenerConfig = m.listenerConfig;
  worldListener = (m.listenerPos && m.listenerPos.length === 3)
    ? { x: m.listenerPos[0], y: m.listenerPos[1], z: m.listenerPos[2] }
    : null;
  updateGhosts(m);
  applyView();
}

function handleBakeStatus(m) {
  bakeStatus.textContent = `command #${m.commandId} — ${m.objectCount} object(s). Run dearvr-writeback.lua in Reaper.`;
}

function handleSceneReset() {
  worldListener = null;
  viewMode = 'world';
  viewButtons.forEach((b) => b.classList.toggle('active', b.dataset.view === 'world'));
  for (const id of [...ghosts.keys()]) removeGhost(id);
  applyView();
}

// ---------------------------------------------------------------------------
// Input: left drag = yaw · middle drag = full orbit · wheel = zoom · hover
// ---------------------------------------------------------------------------
let dragging = false;
let orbiting = false;
let lastX = 0;
let lastY = 0;

renderer.domElement.addEventListener('pointerdown', (e) => {
  lastX = e.clientX;
  lastY = e.clientY;
  if (e.button === 1) {
    orbiting = true;
    e.preventDefault();
  } else if (e.button === 0) {
    dragging = true;
  }
  renderer.domElement.setPointerCapture(e.pointerId);
});

renderer.domElement.addEventListener('pointermove', (e) => {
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
  dragging = false;
  orbiting = false;
  renderer.domElement.releasePointerCapture(e.pointerId);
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
  labelRenderer.setSize(container.clientWidth, container.clientHeight);
});

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
updateCamera();
connect();

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  // Recompute trail fade (opacity decays with real-time age, even when frozen).
  for (const obj of objects.values()) {
    while (obj.history.length > 1 && (now - obj.history[0].t) > TRAIL_MAX_AGE) obj.history.shift();
    pushTrail(obj, now);
  }
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
}
animate();
