'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

// ---------------------------------------------------------------------------
// Scene model: the persistent world-space source of truth for scene
// coordination (spec-scene-coordination.md §6). Each object carries a single
// STATUS (NOT a time-varying timeline):
//
//   { label, status: 'fixed'|'dynamic'|'tracked-single', offset: {x,y,z} }
//
//   - fixed           : world-anchored. The object's LIVE dearVR envelope IS its
//                       world path (authored with the listener at the origin).
//                       Bake = R⁻¹·(dearVR − P). Tracked live in the viewer.
//   - dynamic         : listener-relative. dearVR automation is already relative
//                       to the listener (e.g. a voice in the head); left untouched.
//   - tracked-single  : locked to the listener at a captured offset (bake = constant).
//
// Status is NOT time-varying: an object is always one or the other. There is NO
// world snapshot: a fixed object's world position is always its live dearVR, so
// the viewer tracks it live and a bake never re-reads baked output as world.

const MODES = ['fixed', 'dynamic', 'tracked-single'];
const CENTER = { x: 0.5, y: 0.5, z: 0.5 };

const DEFAULT_MODEL = {
  version: 5,
  project: { fingerprint: null, trackGuids: [], baked: false },
  listener: {},
  objects: {},       // stableId -> { label, status, offset }
  fingerprints: {}
};

function cloneDefault() {
  return {
    version: 5,
    project: { fingerprint: null, trackGuids: [], baked: false },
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

// Migrate an object from an earlier shape to the single-status shape. A timeline
// (`segments`) or the legacy `mode` field collapse to the last-authored status.
function normalizeObject(o) {
  if (!o) return { label: '', status: 'dynamic', offset: { ...CENTER } };
  if (o.status !== undefined) {
    return {
      label: o.label || '',
      status: MODES.includes(o.status) ? o.status : 'dynamic',
      offset: sanitizeOffset(o.offset)
    };
  }
  if (Array.isArray(o.segments)) {
    const segs = o.segments.slice().sort((a, b) => a.t - b.t);
    const last = segs[segs.length - 1] || {};
    return {
      label: o.label || '',
      status: MODES.includes(last.status) ? last.status : 'dynamic',
      offset: sanitizeOffset(last.offset)
    };
  }
  // legacy v2 ({ mode, offset })
  return {
    label: o.label || '',
    status: MODES.includes(o.mode) ? o.mode : 'dynamic',
    offset: sanitizeOffset(o.offset)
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
        const objects = {};
        for (const [id, o] of Object.entries(raw.objects || {})) {
          objects[id] = normalizeObject(o);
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
      this.data.objects[id] = {
        label: label || id,
        status: 'dynamic',
        offset: { ...CENTER }
      };
    } else if (label !== undefined && !this.data.objects[id].label) {
      this.data.objects[id].label = label;
    }
    return this.data.objects[id];
  }

  setStatus(id, status) {
    const obj = this.ensureObject(id);
    obj.status = MODES.includes(status) ? status : 'dynamic';
    return obj.status;
  }

  setOffset(id, offset) {
    const obj = this.ensureObject(id);
    obj.offset = sanitizeOffset(offset);
    return obj.offset;
  }

  // Resolve the object's status/offset (not time-varying).
  resolve(id) {
    const obj = this.data.objects[id];
    if (!obj) return { status: 'dynamic', offset: { ...CENTER } };
    return { status: obj.status, offset: obj.offset || { ...CENTER } };
  }

  // ---- fingerprints / project linkage ----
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

  isBaked() {
    return !!this.data.project.baked;
  }

  setBaked(baked) {
    this.data.project.baked = !!baked;
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }
}

module.exports = { SceneModel, DEFAULT_MODEL, MODES, CENTER };
