'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

// ---------------------------------------------------------------------------
// Scene model: the persistent world-space source of truth for scene
// coordination (spec-scene-coordination.md §6). Stores per-object status,
// authored world paths (for fixed objects), listener-local offsets (for
// tracked-single objects), and drift fingerprints. Reaper automation is the
// OUTPUT; this model is the INPUT that re-bakes are computed from (so
// re-baking never accumulates listener transforms).
//
// Per-project persistence: one JSON file per project (--scene flag).

const DEFAULT_MODEL = {
  version: 2,
  project: { fingerprint: null, trackGuids: [] },
  listener: {},       // reserved (the listener path is authored on the Listener track in Reaper)
  objects: {},        // stableId -> { label, mode, world: [{t,x,y,z}...], offset: {x,y,z} }
  fingerprints: {}    // stableId -> envelope hash (drift detection)
};

// Per-object status: fixed (world-pinned) / dynamic (authored, free) / tracked-single (bound to listener).
const MODES = ['fixed', 'dynamic', 'tracked-single'];

const CENTER = { x: 0.5, y: 0.5, z: 0.5 };

function cloneDefault() {
  return {
    version: 2,
    project: { fingerprint: null, trackGuids: [] },
    listener: {},
    objects: {},
    fingerprints: {}
  };
}

function sanitizeOffset(offset) {
  const o = (offset && typeof offset === 'object') ? offset : {};
  const clamp = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5);
  return { x: clamp(o.x), y: clamp(o.y), z: clamp(o.z) };
}

class SceneModel {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.data = cloneDefault();
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const objects = {};
        for (const [id, o] of Object.entries(raw.objects || {})) {
          objects[id] = {
            label: o.label || id,
            mode: MODES.includes(o.mode) ? o.mode : 'fixed',
            world: Array.isArray(o.world) ? o.world : [],
            offset: sanitizeOffset(o.offset)
          };
        }
        this.data = {
          ...cloneDefault(),
          ...raw,
          project: { ...cloneDefault().project, ...(raw.project || {}) },
          listener: {},
          objects,
          fingerprints: raw.fingerprints || {}
        };
        log(`scene model loaded: ${this.filePath} (${Object.keys(this.data.objects).length} objects)`);
      } else {
        log(`no scene model at ${this.filePath}; starting empty`);
      }
    } catch (e) {
      log(`scene model load failed (${e.message}); starting empty`);
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2) + '\n');
      log(`scene model saved: ${this.filePath}`);
      return true;
    } catch (e) {
      log(`scene model save failed: ${e.message}`);
      return false;
    }
  }

  // ---- objects ----
  ensureObject(id, label) {
    if (!this.data.objects[id]) {
      this.data.objects[id] = { label: label || id, mode: 'fixed', world: [], offset: { ...CENTER } };
    } else if (label !== undefined && !this.data.objects[id].label) {
      this.data.objects[id].label = label;
    }
    return this.data.objects[id];
  }

  setObjectMode(id, mode) {
    if (!MODES.includes(mode)) throw new Error(`invalid mode: ${mode}`);
    this.ensureObject(id).mode = mode;
  }

  getObjectMode(id) {
    return this.data.objects[id] ? this.data.objects[id].mode : 'fixed';
  }

  setObjectOffset(id, offset) {
    this.ensureObject(id).offset = sanitizeOffset(offset);
  }

  getObjectOffset(id) {
    const o = this.data.objects[id];
    return o && o.offset ? { ...o.offset } : { ...CENTER };
  }

  // points: [{t, x, y, z}...] (sparse keyframes, ascending time)
  setObjectWorld(id, points) {
    this.ensureObject(id).world = (points || []).map((p) => ({ t: p.t, x: p.x, y: p.y, z: p.z }));
  }

  getObjectWorld(id) {
    return this.data.objects[id] ? this.data.objects[id].world : [];
  }

  // ---- fingerprints (drift detection) ----
  setFingerprint(id, hash) {
    this.data.fingerprints[id] = hash;
  }

  getFingerprint(id) {
    return this.data.fingerprints[id] || null;
  }

  setProjectFingerprint(hash) {
    this.data.project.fingerprint = hash;
  }

  setTrackGuids(guids) {
    this.data.project.trackGuids = Array.isArray(guids) ? guids.slice() : [];
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }
}

module.exports = { SceneModel, DEFAULT_MODEL, MODES, CENTER };
