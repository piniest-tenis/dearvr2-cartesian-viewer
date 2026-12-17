'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

// ---------------------------------------------------------------------------
// Scene model: the persistent world-space source of truth for scene
// coordination (spec-scene-coordination.md §6). Stores object modes, authored
// world paths, the listener tracking config, and drift fingerprints. Reaper
// automation is the OUTPUT; this model is the INPUT that re-bakes are computed
// from (so re-baking never accumulates listener transforms).
//
// Per-project persistence: one JSON file per project (--scene flag).

const DEFAULT_MODEL = {
  version: 1,
  project: { fingerprint: null, trackGuids: [] },
  listener: { mode: 'none', anchor: null, offset: { x: 0.5, y: 0.5, z: 0.5 }, groupMembers: [] },
  objects: {},       // stableId -> { label, mode, world: [{t,x,y,z}...] }
  fingerprints: {}   // stableId -> envelope hash (drift detection)
};

const MODES = ['scene-fixed', 'fluid-preserve', 'fluid-ride', 'tracked-anchor'];

function cloneDefault() {
  return {
    version: 1,
    project: { fingerprint: null, trackGuids: [] },
    listener: { mode: 'none', anchor: null, offset: { x: 0.5, y: 0.5, z: 0.5 }, groupMembers: [] },
    objects: {},
    fingerprints: {}
  };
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
        this.data = {
          ...cloneDefault(),
          ...raw,
          project: { ...cloneDefault().project, ...(raw.project || {}) },
          listener: { ...cloneDefault().listener, ...(raw.listener || {}), offset: { ...cloneDefault().listener.offset, ...((raw.listener || {}).offset || {}) } },
          objects: raw.objects || {},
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
      this.data.objects[id] = { label: label || id, mode: 'scene-fixed', world: [] };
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
    return this.data.objects[id] ? this.data.objects[id].mode : null;
  }

  // points: [{t, x, y, z}...] (sparse keyframes, ascending time)
  setObjectWorld(id, points) {
    this.ensureObject(id).world = points.map((p) => ({ t: p.t, x: p.x, y: p.y, z: p.z }));
  }

  getObjectWorld(id) {
    return this.data.objects[id] ? this.data.objects[id].world : [];
  }

  // ---- listener ----
  setListenerMode(mode) {
    if (!['none', 'single', 'group'].includes(mode)) throw new Error(`invalid listener mode: ${mode}`);
    this.data.listener.mode = mode;
  }

  setListenerAnchor(id) {
    this.data.listener.anchor = id;
  }

  setListenerOffset(x, y, z) {
    this.data.listener.offset = { x, y, z };
  }

  setListenerGroup(members) {
    this.data.listener.groupMembers = Array.isArray(members) ? members.slice() : [];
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

module.exports = { SceneModel, DEFAULT_MODEL, MODES };
