'use strict';

const log = require('./logger');
const { sanitize, autoColor } = require('./util');

function shortId(id) {
  return id.length > 12 ? id.slice(0, 12) : id;
}

// Authoritative in-memory state: object positions, staleness, and bridge health.
//
// Label precedence (override-wins): effective `label` = user override ?? source label (from the
// bridge's /objmap, i.e. the track name) ?? shortId.
class State {
  constructor(config) {
    this.config = config;
    this.objects = new Map(); // stableId -> object
    this.listener = null;     // { id, label, x, y, z, path:[{t,x,y,z}...] } — the Listener marker track
    this.sceneConfig = null;  // { <trackGUID>: { status, offset } } — from the SceneCoordinator VST
    this.bridge = { online: false, lastSeen: 0, transport: 0, playhead: 0, timeSelStart: 0, timeSelEnd: 0, version: null, objectCount: 0 };
  }

  ensureObject(id) {
    if (!this.objects.has(id)) {
      const src = shortId(id);
      const ov = this.config.getOverride(id) || {};
      this.objects.set(id, {
        id,
        sourceLabel: src,
        label: ov.label || src,
        color: ov.color || autoColor(this.objects.size),
        sourceColor: null,
        hidden: !!ov.hidden,
        display: ov.display || 'ball', // 'human' | 'ball' | 'x'
        mode: 0, // Coordinate System flag
        width: 0, // Stereo Width (0..1)
        speaking: 0, // 1 when audible media is under the playhead (bridge-reported)
        path: null, // full dearVR envelope [{t,x,y,z}...] (for "fixed" world-path capture)
        x: 0.5, y: 0.5, z: 0.5,
        seq: -1,
        alive: true,
        stale: false,
        lastSeen: Date.now()
      });
      log(`new object ${id} -> "${ov.label || src}"`);
    }
    return this.objects.get(id);
  }

  // Bridge-provided label (track name). Returns the effective label.
  setSourceLabel(id, label) {
    const o = this.ensureObject(id);
    o.sourceLabel = label;
    const ov = this.config.getOverride(id);
    if (!ov || !ov.label) o.label = label;
    return o.label;
  }

  // Bridge-provided track color (Reaper track color as "#rrggbb"). Returns true
  // when the effective color changed (so the relay can push a color update).
  setSourceColor(id, color) {
    const o = this.ensureObject(id);
    o.sourceColor = color || null;
    const ov = this.config.getOverride(id);
    let eff = o.color;
    if (ov && ov.color) eff = ov.color;
    else if (color) eff = color;
    const changed = eff !== o.color;
    o.color = eff;
    return changed;
  }

  // Returns true when the position (or width) changed and should be broadcast.
  update(id, x, y, z, seq, alive, width) {
    const o = this.ensureObject(id);

    if (seq !== undefined && seq !== null && seq < o.seq) return false; // out-of-order drop
    if (seq !== undefined && seq !== null) o.seq = seq;

    o.lastSeen = Date.now();

    if (!alive) {
      o.alive = false;
      return false; // staleness loop flips `stale`
    }

    const nx = sanitize(x, 0, 1);
    const ny = sanitize(y, 0, 1);
    const nz = sanitize(z, 0, 1);
    if (nx === null || ny === null || nz === null) {
      log(`reject non-finite/out-of-range for ${id} (x=${x}, y=${y}, z=${z})`);
      return false;
    }

    let changed = o.x !== nx || o.y !== ny || o.z !== nz;
    o.x = nx; o.y = ny; o.z = nz;
    o.alive = true;
    o.stale = false;

    if (width !== undefined && width !== null) {
      const nw = sanitize(width, 0, 1);
      if (nw !== null && nw !== o.width) { o.width = nw; changed = true; }
    }
    return changed;
  }

  applyOverride(id, patch) {
    const o = this.ensureObject(id);
    if (patch.label !== undefined) o.label = patch.label;
    if (patch.color !== undefined) o.color = patch.color;
    if (patch.hidden !== undefined) o.hidden = patch.hidden;
    if (patch.display !== undefined) o.display = patch.display;
  }

  removeObject(id) {
    this.objects.delete(id);
  }

  snapshot() {
    const objects = {};
    for (const [id, o] of this.objects) {
      objects[id] = {
        label: o.label, color: o.color, hidden: o.hidden, mode: o.mode, display: o.display,
        x: o.x, y: o.y, z: o.z, width: o.width, stale: o.stale, speaking: o.speaking
      };
    }
    return { objects, bridge: { ...this.bridge }, listener: this.listener };
  }
}

module.exports = { State };
