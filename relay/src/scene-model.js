'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

// ---------------------------------------------------------------------------
// Scene model: the persistent world-space source of truth for scene
// coordination (spec-scene-coordination.md §6). Each object carries a
// time-stamped STATUS TIMELINE — an ordered list of segments:
//
//   { t, status: 'fixed'|'dynamic'|'tracked-single', world: [{t,x,y,z}], offset: {x,y,z} }
//
//   - fixed           : world-space motion is the source of truth (bake = R⁻¹·(world − P))
//   - dynamic         : dearVR automation is the source of truth (untouched)
//   - tracked-single  : locked to the listener at a captured offset (bake = constant)
//
// Status changes are authored at the playhead: "track" captures the object's
// current listener-relative position as the offset; "fixed" captures its dearVR
// envelope as the world path; the next status change is the "break". The bake
// composes the segments into one continuous dearVR envelope.

const MODES = ['fixed', 'dynamic', 'tracked-single'];
const FACING_MODES = ['velocity', 'look-at'];
const CENTER = { x: 0.5, y: 0.5, z: 0.5 };

const DEFAULT_MODEL = {
  version: 4,
  project: { fingerprint: null, trackGuids: [] },
  listener: { facing: [{ t: 0, mode: 'velocity', target: null }] },
  objects: {},       // stableId -> { label, segments: [{t, status, world, offset}] }
  fingerprints: {}
};

function cloneDefault() {
  return {
    version: 4,
    project: { fingerprint: null, trackGuids: [] },
    listener: { facing: [{ t: 0, mode: 'velocity', target: null }] },
    objects: {},
    fingerprints: {}
  };
}

function sanitizeOffset(offset) {
  const o = (offset && typeof offset === 'object') ? offset : {};
  const clamp = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5);
  return { x: clamp(o.x), y: clamp(o.y), z: clamp(o.z) };
}

function sanitizeWorld(points) {
  if (!Array.isArray(points)) return [];
  return points
    .filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))
    .map((p) => ({ t: p.t, x: p.x, y: p.y, z: p.z }))
    .sort((a, b) => a.t - b.t);
}

// Migrate an object from the v2 shape ({mode, world, offset}) to the v3
// timeline shape. Returns a normalized object.
function normalizeObject(o) {
  if (o && Array.isArray(o.segments)) {
    return {
      label: o.label || '',
      segments: o.segments
        .map((s) => ({
          t: Number.isFinite(s.t) ? s.t : 0,
          status: MODES.includes(s.status) ? s.status : 'dynamic',
          world: sanitizeWorld(s.world),
          offset: sanitizeOffset(s.offset)
        }))
        .sort((a, b) => a.t - b.t)
    };
  }
  // legacy v2
  return {
    label: o ? (o.label || '') : '',
    segments: [{
      t: 0,
      status: MODES.includes(o && o.mode) ? o.mode : 'dynamic',
      world: sanitizeWorld(o && o.world),
      offset: sanitizeOffset(o && o.offset)
    }]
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
        const rawFacing = (raw.listener && Array.isArray(raw.listener.facing)) ? raw.listener.facing : null;
        const facing = rawFacing && rawFacing.length
          ? rawFacing.map((f) => ({
              t: Number.isFinite(f.t) ? f.t : 0,
              mode: FACING_MODES.includes(f.mode) ? f.mode : 'velocity',
              target: f.target || null
            })).sort((a, b) => a.t - b.t)
          : [{ t: 0, mode: 'velocity', target: null }];
        this.data = {
          ...cloneDefault(),
          ...raw,
          project: { ...cloneDefault().project, ...(raw.project || {}) },
          listener: { facing },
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
        segments: [{ t: 0, status: 'dynamic', world: [], offset: { ...CENTER } }]
      };
    } else if (label !== undefined && !this.data.objects[id].label) {
      this.data.objects[id].label = label;
    }
    return this.data.objects[id];
  }

  // Add (or replace, at the same time) a status segment.
  addSegment(id, t, status, world, offset) {
    const obj = this.ensureObject(id);
    const seg = {
      t: Number.isFinite(t) ? t : 0,
      status: MODES.includes(status) ? status : 'dynamic',
      world: sanitizeWorld(world),
      offset: sanitizeOffset(offset)
    };
    const i = obj.segments.findIndex((s) => Math.abs(s.t - seg.t) < 1e-6);
    if (i >= 0) obj.segments[i] = seg; else obj.segments.push(seg);
    obj.segments.sort((a, b) => a.t - b.t);
    return seg;
  }

  getSegments(id) {
    return this.data.objects[id] ? this.data.objects[id].segments : [];
  }

  // The segment active at time t (the last segment whose t <= t).
  segmentAt(id, t) {
    const segs = this.getSegments(id);
    let active = null;
    for (const s of segs) {
      if (s.t <= t) active = s; else break;
    }
    return active;
  }

  // Resolve the object's status/world/offset at time t.
  resolve(id, t) {
    const s = this.segmentAt(id, t);
    if (!s) return { status: 'dynamic', world: [], offset: { ...CENTER } };
    return { status: s.status, world: s.world || [], offset: s.offset || { ...CENTER } };
  }

  // Replace the object's entire timeline (normalized).
  setSegments(id, segments) {
    const obj = this.ensureObject(id);
    obj.segments = (segments || []).map((s) => ({
      t: Number.isFinite(s.t) ? s.t : 0,
      status: MODES.includes(s.status) ? s.status : 'dynamic',
      world: sanitizeWorld(s.world),
      offset: sanitizeOffset(s.offset)
    })).sort((a, b) => a.t - b.t);
    if (obj.segments.length === 0) {
      obj.segments = [{ t: 0, status: 'dynamic', world: [], offset: { ...CENTER } }];
    }
    return obj.segments;
  }

  // Update the offset of the segment active at time t.
  updateSegmentOffset(id, t, offset) {
    const seg = this.segmentAt(id, t);
    if (seg) seg.offset = sanitizeOffset(offset);
    return seg;
  }

  // ---- listener facing (camera orientation) ----
  // Add (or replace, at the same time) a facing segment.
  addFacingSegment(t, mode, target) {
    const seg = {
      t: Number.isFinite(t) ? t : 0,
      mode: FACING_MODES.includes(mode) ? mode : 'velocity',
      target: target || null
    };
    const list = this.data.listener.facing;
    const i = list.findIndex((s) => Math.abs(s.t - seg.t) < 1e-6);
    if (i >= 0) list[i] = seg; else list.push(seg);
    list.sort((a, b) => a.t - b.t);
    return seg;
  }

  // The facing segment active at time t.
  facingAt(t) {
    const list = this.data.listener.facing;
    let active = null;
    for (const s of list) {
      if (s.t <= t) active = s; else break;
    }
    return active || { t: 0, mode: 'velocity', target: null };
  }

  setFacing(segments) {
    const list = (segments || []).map((f) => ({
      t: Number.isFinite(f.t) ? f.t : 0,
      mode: FACING_MODES.includes(f.mode) ? f.mode : 'velocity',
      target: f.target || null
    })).sort((a, b) => a.t - b.t);
    this.data.listener.facing = list.length ? list : [{ t: 0, mode: 'velocity', target: null }];
    return this.data.listener.facing;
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

module.exports = { SceneModel, DEFAULT_MODEL, MODES, FACING_MODES, CENTER };
