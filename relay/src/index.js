'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const osc = require('osc');
const { WebSocketServer } = require('ws');

const log = require('./logger');
const { State } = require('./state');
const { Config } = require('./config');
const { SceneModel } = require('./scene-model');
const { CommandChannel } = require('./command-channel');
const { previewFromPositions, worldPositions, bake } = require('./bake-engine');
const { sanitizeInt } = require('./util');

// --- CLI args ---
const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
}
const HOST = '127.0.0.1';
const OSC_PORT = parseInt(arg('--osc-port', '8000'), 10);
const HTTP_PORT = parseInt(arg('--http-port', '8001'), 10);
const CONFIG_PATH = arg('--config', path.join(__dirname, '..', 'config.json'));
const PUBLIC_DIR = path.resolve(arg('--public', path.join(__dirname, '..', 'public')));
const FILE_PATH = arg('--file', path.join(os.tmpdir(), 'dearvr-monitor', 'state.json'));
const SCENE_PATH = arg('--scene', path.join(__dirname, '..', 'scene.json'));
const COMMAND_PATH = arg('--command', path.join(os.tmpdir(), 'dearvr-monitor', 'command.json'));

const STALE_MS = 1500;          // object considered stale after this without a report
const BRIDGE_TIMEOUT_MS = 3000; // bridge considered offline after this without a heartbeat
const FLUSH_MS = 33;            // ~30 Hz coalesced broadcast
const MAX_BUFFERED = 1_000_000; // per-client backpressure threshold (bytes)

const config = new Config(CONFIG_PATH);
const state = new State(config);
const sceneModel = new SceneModel(SCENE_PATH);
const commandChannel = new CommandChannel(COMMAND_PATH);

// The listener path is authored on the Listener track in Reaper (read from the
// bridge's state file). Per-object status/offsets live in the scene model, and
// are mirrored to the SceneCoordinator VST (authoritative in the .rpp).
let sceneConfigApplied = false; // cold-start: apply the VST's config once

// --- Static file server (path-confined) ---
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.resolve(PUBLIC_DIR, '.' + urlPath);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end('forbidden'); return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

// --- WebSocket ---
const wss = new WebSocketServer({ server, path: '/ws' });
const clients = new Set();

function send(ws, obj) {
  if (ws.readyState !== 1) return;
  if (ws.bufferedAmount > MAX_BUFFERED) return; // drop-oldest: skip a lagging client this flush
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* client likely closing */ }
}

function broadcast(obj) {
  for (const ws of clients) send(ws, obj);
}

// Compute the dry-run preview (dearVR bake result + world-space positions) from
// current positions + scene model.
function broadcastPreview() {
  const positions = {};
  for (const [id, o] of state.objects) positions[id] = { x: o.x, y: o.y, z: o.z };
  const listener = state.listener;
  const listenerPos = listener ? [listener.x, listener.y, listener.z] : null;
  const listenerPath = listener && listener.path && listener.path.length ? listener.path : null;
  const playhead = state.bridge.playhead;
  const preview = previewFromPositions(sceneModel, positions, listenerPos);
  const world = worldPositions(sceneModel, positions, listenerPath, listenerPos, playhead);
  broadcast({
    type: 'preview',
    listenerPos,
    listenerForward: world.listenerForward,
    objects: preview.objects,
    worldObjects: world.objects
  });
}

// Capture each FIXED object's world position once (first seen). Prevents re-bake
// accumulation (D12): world positions are never re-derived from baked output.
function syncSceneModelFromState() {
  for (const [id, o] of state.objects) {
    const obj = sceneModel.ensureObject(id, o.label);
    if (obj.mode === 'fixed' && (!obj.world || obj.world.length === 0)) {
      sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
    }
  }
}

// Detect drift: a FIXED object's captured world position differs from its current
// position (the user hand-edited automation since the last capture).
function detectDrift() {
  const drift = [];
  for (const [id, o] of state.objects) {
    const obj = sceneModel.data.objects[id];
    if (!obj || obj.mode !== 'fixed') continue;
    const world = sceneModel.getObjectWorld(id);
    if (world && world.length) {
      const w = world[0];
      const dx = w.x - o.x, dy = w.y - o.y, dz = w.z - o.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > 0.001) {
        drift.push({ id, label: o.label, from: { x: w.x, y: w.y, z: w.z }, to: { x: o.x, y: o.y, z: o.z }, distance: d });
      }
    }
  }
  return drift;
}

// State snapshot enriched with per-object coordination status + offset.
function sceneSnapshot() {
  const snap = state.snapshot();
  for (const [id, o] of Object.entries(snap.objects)) {
    const obj = sceneModel.data.objects[id];
    o.status = obj ? obj.mode : 'fixed';
    o.offset = sceneModel.getObjectOffset(id);
  }
  return snap;
}

// Build the full scene config (per-object status + offset) as a plain object.
function buildSceneConfig() {
  const cfg = {};
  for (const [id] of state.objects) {
    cfg[id] = { status: sceneModel.getObjectMode(id), offset: sceneModel.getObjectOffset(id) };
  }
  return cfg;
}

// Persist the scene config to the SceneCoordinator VST (via the command channel).
function syncSceneConfigToVst() {
  commandChannel.send('set-scene-config', { json: JSON.stringify(buildSceneConfig()) });
}

// Apply a config read back from the VST (cold-start source of truth). Only for
// live objects; fixed objects capture their world position on first apply.
function applySceneConfig(cfg) {
  for (const [id, c] of Object.entries(cfg || {})) {
    if (!state.objects.has(id) || !c || typeof c !== 'object') continue;
    if (['fixed', 'dynamic', 'tracked-single'].includes(c.status)) {
      sceneModel.setObjectMode(id, c.status);
    }
    if (c.offset && typeof c.offset === 'object') {
      sceneModel.setObjectOffset(id, c.offset);
    }
    if (sceneModel.getObjectMode(id) === 'fixed' && sceneModel.getObjectWorld(id).length === 0) {
      const o = state.objects.get(id);
      if (o) sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
    }
  }
}

// Coalesced, latest-per-object updates per client.
function queueUpdate(id) {
  const o = state.objects.get(id);
  if (!o) return;
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    ws.__pending.set(id, { type: 'update', id, x: o.x, y: o.y, z: o.z, width: o.width, seq: o.seq, stale: o.stale });
  }
}

setInterval(() => {
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    for (const u of ws.__pending.values()) send(ws, u);
    ws.__pending.clear();
  }
}, FLUSH_MS);

wss.on('connection', (ws) => {
  ws.__pending = new Map();
  clients.add(ws);
  send(ws, { type: 'snapshot', ...sceneSnapshot() });
  log(`viewer connected (${clients.size} client(s))`);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }

    if (msg.type === 'setOverride' && msg.id) {
      const patch = {};
      if ('label' in msg) patch.label = msg.label;
      if ('color' in msg) patch.color = msg.color;
      if ('hidden' in msg) patch.hidden = !!msg.hidden;
      if ('display' in msg && ['human', 'ball', 'x'].includes(msg.display)) patch.display = msg.display;
      config.setOverride(msg.id, patch);
      state.applyOverride(msg.id, patch);
      broadcast({ type: 'object', id: msg.id, ...patch });
    } else if (msg.type === 'saveConfig') {
      config.save();
    } else if (msg.type === 'set-object-status') {
      const ids = Array.isArray(msg.ids) ? msg.ids : [];
      const status = msg.status;
      for (const id of ids) {
        if (!state.objects.has(id)) continue;
        sceneModel.setObjectMode(id, status);
        // Pinning as fixed captures its current position as the world position.
        if (status === 'fixed') {
          const o = state.objects.get(id);
          const world = sceneModel.getObjectWorld(id);
          if (!world || world.length === 0) sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
        }
      }
      sceneModel.save();
      syncSceneConfigToVst();
      broadcast({ type: 'object-status', ids, status });
      broadcastPreview();
    } else if (msg.type === 'set-object-offset') {
      if (msg.id && state.objects.has(msg.id) && msg.offset && typeof msg.offset === 'object') {
        sceneModel.setObjectOffset(msg.id, msg.offset);
        sceneModel.save();
        syncSceneConfigToVst();
        broadcast({ type: 'object-offset', id: msg.id, offset: sceneModel.getObjectOffset(msg.id) });
        broadcastPreview();
      }
    } else if (msg.type === 'apply') {
      const drift = detectDrift();
      if (drift.length) {
        log(`apply: drift detected on ${drift.length} object(s)`);
        broadcast({ type: 'drift', objects: drift });
      }
      syncSceneModelFromState();
      const listenerPath = state.listener && state.listener.path && state.listener.path.length
        ? state.listener.path
        : (state.listener ? [{ t: 0, x: state.listener.x, y: state.listener.y, z: state.listener.z }] : null);
      const result = bake(sceneModel, listenerPath);
      const objects = {};
      for (const [id, o] of Object.entries(result.objects)) {
        if (o.points && o.points.length) objects[id] = o.points;
      }
      const cmd = commandChannel.send('bake', { objects });
      log(`apply: ${Object.keys(objects).length} object(s) -> command #${cmd.commandId}`);
      broadcast({ type: 'bake-status', commandId: cmd.commandId, objectCount: Object.keys(objects).length });
    } else if (msg.type === 're-import') {
      for (const [id, o] of state.objects) {
        const obj = sceneModel.data.objects[id];
        if (obj && obj.mode === 'fixed') {
          sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
        }
      }
      sceneModel.save();
      broadcast({ type: 're-imported', objectCount: state.objects.size });
    } else if (msg.type === 'reset-scene') {
      // Return to a neutral "receive" state for the next scene (D33/D34).
      for (const [id, o] of state.objects) {
        sceneModel.ensureObject(id, o.label);
        sceneModel.setObjectMode(id, 'fixed');
        sceneModel.setObjectOffset(id, { x: 0.5, y: 0.5, z: 0.5 });
        sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
      }
      sceneModel.save();
      syncSceneConfigToVst();
      log('scene reset');
      broadcast({ type: 'scene-reset' });
      broadcastPreview();
    }
  });

  ws.on('close', () => { clients.delete(ws); log(`viewer disconnected (${clients.size} client(s))`); });
});

// --- OSC ingest ---
const udp = new osc.UDPPort({ localAddress: HOST, localPort: OSC_PORT, metadata: true });

udp.on('message', (msg) => {
  const addr = (msg.address || '').split('/').filter(Boolean);
  const a = msg.args || [];
  const val = (i) => (a[i] && a[i].value !== undefined) ? a[i].value : undefined;

  if (addr[0] === 'obj' && addr[1]) {
    // /obj/<stableId>  <x> <y> <z> <seq> <alive>
    const id = addr[1];
    const changed = state.update(id, val(0), val(1), val(2), sanitizeInt(val(3), -1), sanitizeInt(val(4), 1));
    if (changed) queueUpdate(id);
  } else if (addr[0] === 'objmap' && addr[1]) {
    // /objmap/<stableId>  <label> <mode>
    const id = addr[1];
    let labelChanged = false;
    if (val(0) !== undefined) {
      const before = state.objects.get(id) ? state.objects.get(id).label : undefined;
      const eff = state.setSourceLabel(id, String(val(0)));
      labelChanged = before !== eff;
    }
    const o = state.objects.get(id);
    if (o && val(1) !== undefined) o.mode = sanitizeInt(val(1), 0);
    if (labelChanged && o) broadcast({ type: 'object', id, label: o.label, color: o.color, hidden: o.hidden });
  } else if (addr[0] === 'bridge') {
    const sub = addr[1];
    if (sub === 'heartbeat') {
      state.bridge.lastSeen = Date.now();
      state.bridge.online = true;
    } else if (sub === 'transport') {
      state.bridge.transport = sanitizeInt(val(0), 0);
      broadcast({ type: 'bridge', online: state.bridge.online, transport: state.bridge.transport });
    } else if (sub === 'version') {
      state.bridge.version = String(val(0));
      log(`bridge version: ${state.bridge.version}`);
    } else if (sub === 'objects') {
      state.bridge.objectCount = sanitizeInt(val(0), 0);
    }
  }
});

udp.on('error', (err) => log(`OSC error: ${err.message}`));
udp.open();

// --- File source (Reaper bridge writes a JSON state file; no LuaSocket needed) ---
const { FileSource } = require('./file-source');
const fileSource = new FileSource(FILE_PATH, state);
setInterval(() => {
  const r = fileSource.poll();
  if (!r) return;
  for (const id of r.changed) queueUpdate(id);
  if (r.transportChanged || r.playheadChanged) {
    broadcast({ type: 'bridge', online: state.bridge.online, transport: state.bridge.transport, playhead: state.bridge.playhead });
  }
  // Cold-start: apply the VST's scene config once (authoritative on load).
  if (!sceneConfigApplied && state.sceneConfig && Object.keys(state.sceneConfig).length) {
    applySceneConfig(state.sceneConfig);
    sceneConfigApplied = true;
    sceneModel.save();
    log(`scene config applied from VST (${Object.keys(state.sceneConfig).length} object(s))`);
    broadcastPreview();
  }
}, 33);
log(`file source watching ${FILE_PATH}`);

// --- Staleness / bridge-offline loop ---
setInterval(() => {
  const now = Date.now();
  for (const o of state.objects.values()) {
    const shouldStale = !o.alive || (now - o.lastSeen > STALE_MS);
    if (shouldStale !== o.stale) {
      o.stale = shouldStale;
      queueUpdate(o.id);
    }
  }
  if (state.bridge.online && now - state.bridge.lastSeen > BRIDGE_TIMEOUT_MS) {
    state.bridge.online = false;
    log('bridge offline (heartbeat timeout)');
    broadcast({ type: 'bridge', online: false });
  }
}, STALE_MS);

// Periodic preview refresh so the dry-run + world view follow live motion/scrubbing.
setInterval(broadcastPreview, 100);

server.listen(HTTP_PORT, HOST, () => log(`http+ws on http://${HOST}:${HTTP_PORT}`));
log(`osc on udp://${HOST}:${OSC_PORT}`);
