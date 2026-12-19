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
const { worldPositions, bake } = require('./bake-engine');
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

// Compute the world-space positions + listener facing from current positions +
// scene model (drives the viewer's World view).
function broadcastPreview() {
  const positions = {};
  for (const [id, o] of state.objects) positions[id] = { x: o.x, y: o.y, z: o.z };
  const listener = state.listener;
  const listenerPos = listener ? [listener.x, listener.y, listener.z] : null;
  const listenerPath = listener && listener.path && listener.path.length ? listener.path : null;
  const yawPath = listener && listener.yawPath && listener.yawPath.length ? listener.yawPath : null;
  const pitchPath = listener && listener.pitchPath && listener.pitchPath.length ? listener.pitchPath : null;
  const playhead = state.bridge.playhead;
  const world = worldPositions(sceneModel, positions, listenerPath, listenerPos, yawPath, pitchPath, playhead);
  broadcast({
    type: 'preview',
    listenerPos,
    listenerForward: world.listenerForward,
    worldObjects: world.objects
  });
}

// State snapshot enriched with each object's (time-invariant) status + offset.
function sceneSnapshot() {
  const snap = state.snapshot();
  for (const [id, o] of Object.entries(snap.objects)) {
    const r = sceneModel.resolve(id);
    o.status = r.status;
    o.offset = r.offset;
  }
  snap.baked = sceneModel.isBaked();
  return snap;
}

// Build the full scene config (per-object status + offset).
function buildSceneConfig() {
  const cfg = {};
  for (const [id] of state.objects) {
    const obj = sceneModel.data.objects[id];
    cfg[id] = obj ? { status: obj.status, offset: obj.offset } : { status: 'dynamic', offset: { x: 0.5, y: 0.5, z: 0.5 } };
  }
  return cfg;
}

// Persist the scene config to the SceneCoordinator VST (via the command channel).
function syncSceneConfigToVst() {
  commandChannel.send('set-scene-config', { json: JSON.stringify(buildSceneConfig()) });
}

// Apply a config read back from the VST (cold-start source of truth).
function applySceneConfig(cfg) {
  for (const [id, c] of Object.entries(cfg || {})) {
    if (!state.objects.has(id) || !c || typeof c !== 'object') continue;
    if (c.status) sceneModel.setStatus(id, c.status);
    if (c.offset) sceneModel.setOffset(id, c.offset);
  }
}

// Coalesced, latest-per-object updates per client.
function queueUpdate(id) {
  const o = state.objects.get(id);
  if (!o) return;
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    ws.__pending.set(id, { type: 'update', id, x: o.x, y: o.y, z: o.z, width: o.width, seq: o.seq, stale: o.stale, speaking: o.speaking });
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
        const o = state.objects.get(id);
        if (!o) continue;
        if (status === 'tracked-single') {
          // Lock to the listener at the object's current listener-relative position.
          sceneModel.setStatus(id, 'tracked-single');
          sceneModel.setOffset(id, { x: o.x, y: o.y, z: o.z });
        } else {
          // fixed/dynamic are just a status flag: a fixed object's world path is
          // its LIVE dearVR envelope (read at bake time), never a snapshot.
          sceneModel.setStatus(id, status);
        }
      }
      sceneModel.save();
      syncSceneConfigToVst();
      const offsets = {};
      for (const id of ids) offsets[id] = sceneModel.resolve(id).offset;
      broadcast({ type: 'object-status', ids, status, offsets });
      broadcastPreview();
    } else if (msg.type === 'set-object-offset') {
      if (msg.id && state.objects.has(msg.id) && msg.offset && typeof msg.offset === 'object') {
        sceneModel.setOffset(msg.id, msg.offset);
        sceneModel.save();
        syncSceneConfigToVst();
        broadcast({ type: 'object-offset', id: msg.id, offset: sceneModel.resolve(msg.id).offset });
        broadcastPreview();
      }
    } else if (msg.type === 'apply') {
      if (sceneModel.isBaked()) {
        log('apply: blocked — scene already baked (undo in Reaper first)');
        broadcast({ type: 'bake-blocked' });
      } else {
        const listenerPath = state.listener && state.listener.path && state.listener.path.length
          ? state.listener.path
          : (state.listener ? [{ t: 0, x: state.listener.x, y: state.listener.y, z: state.listener.z }] : null);
        const yawPath = state.listener && state.listener.yawPath && state.listener.yawPath.length
          ? state.listener.yawPath : null;
        const pitchPath = state.listener && state.listener.pitchPath && state.listener.pitchPath.length
          ? state.listener.pitchPath : null;
        // Each object's live dearVR envelope (a fixed object's world path).
        const objectPaths = {};
        for (const [id, o] of state.objects) {
          objectPaths[id] = (o.path && o.path.length) ? o.path : [{ t: 0, x: o.x, y: o.y, z: o.z }];
        }
        const range = msg.range || 'full';
        let startTime = null;
        let endTime = null;
        if (range === 'playhead') {
          startTime = state.bridge.playhead;
        } else if (range === 'time-selection') {
          startTime = state.bridge.timeSelStart;
          endTime = state.bridge.timeSelEnd;
        }
        const result = bake(sceneModel, listenerPath, objectPaths, yawPath, pitchPath, null, startTime, endTime);
        const objects = {};
        for (const [id, o] of Object.entries(result.objects)) {
          if (o.points && o.points.length) objects[id] = o.points;
        }
        // After baking, the listener returns to center: zero its position (X/Y/Z
        // -> 0.5), pan -> center, volume -> level over the baked span.
        const listener = (state.listener && state.listener.id) ? { id: state.listener.id } : null;
        if (listener && listenerPath && listenerPath.length) {
          listener.t0 = (startTime !== null) ? startTime : listenerPath[0].t;
          listener.t1 = (endTime !== null) ? endTime : listenerPath[listenerPath.length - 1].t;
        }
        const cmd = commandChannel.send('bake', { objects, listener });
        sceneModel.setBaked(true);
        sceneModel.save();
        log(`apply: ${Object.keys(objects).length} object(s) -> command #${cmd.commandId}`);
        broadcast({ type: 'bake-status', commandId: cmd.commandId, objectCount: Object.keys(objects).length });
        broadcast({ type: 'baked', baked: true });
      }
    } else if (msg.type === 'mark-unbaked') {
      sceneModel.setBaked(false);
      sceneModel.save();
      log('mark-unbaked: re-bake re-enabled');
      broadcast({ type: 'baked', baked: false });
    } else if (msg.type === 'reset-scene') {
      // Return to a neutral "receive" state for the next scene (D33/D34).
      for (const [id] of state.objects) {
        sceneModel.setStatus(id, 'dynamic');
        sceneModel.setOffset(id, { x: 0.5, y: 0.5, z: 0.5 });
      }
      sceneModel.setBaked(false);
      sceneModel.save();
      syncSceneConfigToVst();
      log('scene reset');
      broadcast({ type: 'scene-reset' });
      broadcast({ type: 'baked', baked: false });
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
  for (const id of (r.colorChanged || [])) {
    const o = state.objects.get(id);
    if (o) broadcast({ type: 'object', id, color: o.color });
  }
  if (r.objectsChanged) {
    // A track/dearVR instance was added or removed: resend the full snapshot so
    // the viewer adds/removes the pawn immediately (position updates alone can't
    // introduce a brand-new object).
    broadcast({ type: 'snapshot', ...sceneSnapshot() });
  }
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
