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
const { previewFromPositions, bake } = require('./bake-engine');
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

// Listener tracking config (in-memory mirror of the scene model's listener).
const listenerConfig = {
  mode: sceneModel.data.listener.mode || 'none',
  anchor: sceneModel.data.listener.anchor || null,
  offset: { ...(sceneModel.data.listener.offset || { x: 0.5, y: 0.5, z: 0.5 }) },
  groupMembers: (sceneModel.data.listener.groupMembers || []).slice()
};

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

// Compute the static dry-run preview from current positions + listener config.
function broadcastPreview() {
  const positions = {};
  for (const [id, o] of state.objects) positions[id] = { x: o.x, y: o.y, z: o.z };
  const preview = previewFromPositions(positions, listenerConfig);
  broadcast({ type: 'preview', listenerConfig: listenerConfig, ...preview });
}

// Capture each object's world path into the scene model once (first seen).
// Prevents re-bake accumulation (D12): world paths are never re-derived from baked output.
function syncSceneModelFromState() {
  for (const [id, o] of state.objects) {
    const obj = sceneModel.ensureObject(id, o.label);
    if (!obj.world || obj.world.length === 0) {
      sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
    }
  }
}

// Detect drift: the scene model's captured world path differs from the current
// position (the user hand-edited automation since the last capture).
function detectDrift() {
  const drift = [];
  for (const [id, o] of state.objects) {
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
  send(ws, { type: 'snapshot', listenerConfig: listenerConfig, ...state.snapshot() });
  log(`viewer connected (${clients.size} client(s))`);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }

    if (msg.type === 'setOverride' && msg.id) {
      const patch = {};
      if ('label' in msg) patch.label = msg.label;
      if ('color' in msg) patch.color = msg.color;
      if ('hidden' in msg) patch.hidden = !!msg.hidden;
      config.setOverride(msg.id, patch);
      state.applyOverride(msg.id, patch);
      broadcast({ type: 'object', id: msg.id, ...patch });
    } else if (msg.type === 'saveConfig') {
      config.save();
    } else if (msg.type === 'setListener') {
      if (msg.mode !== undefined) { listenerConfig.mode = msg.mode; sceneModel.setListenerMode(msg.mode); }
      if (msg.anchor !== undefined) { listenerConfig.anchor = msg.anchor; sceneModel.setListenerAnchor(msg.anchor); }
      if (msg.offset !== undefined && typeof msg.offset === 'object') {
        const x = Number.isFinite(msg.offset.x) ? msg.offset.x : 0.5;
        const y = Number.isFinite(msg.offset.y) ? msg.offset.y : 0.5;
        const z = Number.isFinite(msg.offset.z) ? msg.offset.z : 0.5;
        listenerConfig.offset = { x, y, z };
        sceneModel.setListenerOffset(x, y, z);
      }
      if (Array.isArray(msg.groupMembers)) {
        listenerConfig.groupMembers = msg.groupMembers.slice();
        sceneModel.setListenerGroup(msg.groupMembers);
      }
      sceneModel.save();
      broadcastPreview();
    } else if (msg.type === 'apply') {
      const drift = detectDrift();
      if (drift.length) {
        log(`apply: drift detected on ${drift.length} object(s)`);
        broadcast({ type: 'drift', objects: drift });
      }
      syncSceneModelFromState();
      const result = bake(sceneModel);
      const objects = {};
      for (const [id, o] of Object.entries(result.objects)) {
        if (o.points && o.points.length) objects[id] = o.points;
      }
      const cmd = commandChannel.send('bake', { objects });
      log(`apply: ${Object.keys(objects).length} object(s) -> command #${cmd.commandId}`);
      broadcast({ type: 'bake-status', commandId: cmd.commandId, objectCount: Object.keys(objects).length });
    } else if (msg.type === 're-import') {
      for (const [id, o] of state.objects) {
        sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
      }
      sceneModel.save();
      broadcast({ type: 're-imported', objectCount: state.objects.size });
    } else if (msg.type === 'reset-scene') {
      // Return to a neutral "receive" state for the next scene (D33/D34).
      listenerConfig.mode = 'none';
      listenerConfig.anchor = null;
      listenerConfig.offset = { x: 0.5, y: 0.5, z: 0.5 };
      listenerConfig.groupMembers = [];
      sceneModel.setListenerMode('none');
      sceneModel.setListenerAnchor(null);
      sceneModel.setListenerOffset(0.5, 0.5, 0.5);
      sceneModel.setListenerGroup([]);
      for (const [id, o] of state.objects) {
        sceneModel.setObjectWorld(id, [{ t: 0, x: o.x, y: o.y, z: o.z }]);
      }
      sceneModel.save();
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

// Periodic preview refresh so the dry-run follows live motion.
setInterval(broadcastPreview, 500);

server.listen(HTTP_PORT, HOST, () => log(`http+ws on http://${HOST}:${HTTP_PORT}`));
log(`osc on udp://${HOST}:${OSC_PORT}`);
