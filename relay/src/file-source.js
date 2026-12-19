'use strict';

const fs = require('fs');
const log = require('./logger');
const { sanitizeInt, sanitize } = require('./util');

// Reads the JSON state file written by the Reaper bridge (atomic write: tmp + rename).
// Feeds the same State that the OSC ingest uses, so the viewer is transport-agnostic.
class FileSource {
  constructor(filePath, state) {
    this.filePath = filePath;
    this.state = state;
    this.lastMtimeMs = 0;
    this.knownIds = null; // Set of object ids reported on the previous poll
  }

  // Returns { changed: [ids], transportChanged: bool } on a fresh read, or null when unchanged.
  poll() {
    let st;
    try { st = fs.statSync(this.filePath); } catch (e) { return null; }
    if (st.mtimeMs === this.lastMtimeMs) return null;
    this.lastMtimeMs = st.mtimeMs;

    let data;
    try { data = JSON.parse(fs.readFileSync(this.filePath, 'utf8')); } catch (e) {
      log(`file source: skipping partial/invalid JSON (${e.message})`);
      return null;
    }

    const b = this.state.bridge;
    b.lastSeen = Date.now();
    b.online = true;
    if (data.version !== undefined) b.version = String(data.version);

    let transportChanged = false;
    if (data.transport !== undefined) {
      const t = sanitizeInt(data.transport, 0);
      if (t !== b.transport) { b.transport = t; transportChanged = true; }
    }

    let playheadChanged = false;
    if (data.playhead !== undefined && Number.isFinite(data.playhead)) {
      if (data.playhead !== b.playhead) { b.playhead = data.playhead; playheadChanged = true; }
    }

    if (data.timeSelStart !== undefined && Number.isFinite(data.timeSelStart)) b.timeSelStart = data.timeSelStart;
    if (data.timeSelEnd !== undefined && Number.isFinite(data.timeSelEnd)) b.timeSelEnd = data.timeSelEnd;

    const objects = Array.isArray(data.objects) ? data.objects : [];
    b.objectCount = objects.length;

    const changed = [];
    const colorChanged = [];
    const seen = new Set();
    for (const o of objects) {
      if (!o || !o.id) continue;
      seen.add(o.id);
      if (o.label !== undefined) this.state.setSourceLabel(o.id, String(o.label));
      if (o.color !== undefined && this.state.setSourceColor(o.id, String(o.color))) {
        colorChanged.push(o.id);
      }
      const obj = this.state.objects.get(o.id);
      if (obj && o.mode !== undefined) obj.mode = sanitizeInt(o.mode, 0);
      const ok = this.state.update(o.id, o.x, o.y, o.z, o.seq, o.alive === undefined ? 1 : sanitizeInt(o.alive, 1), o.width);
      if (ok) changed.push(o.id);
      // "speaking" flag (audible media under the playhead).
      const sp = this.state.objects.get(o.id);
      if (sp && o.speaking !== undefined) {
        const s = sanitizeInt(o.speaking, 0);
        if (sp.speaking !== s) { sp.speaking = s; if (!ok) changed.push(o.id); }
      }
      // Full dearVR envelope (for "fixed" world-path capture).
      if (sp && Array.isArray(o.path)) {
        const p = [];
        for (const k of o.path) {
          if (!k || !Number.isFinite(k.t)) continue;
          const px = sanitize(k.x, 0, 1), py = sanitize(k.y, 0, 1), pz = sanitize(k.z, 0, 1);
          if (px === null || py === null || pz === null) continue;
          p.push({ t: k.t, x: px, y: py, z: pz });
        }
        sp.path = p.length ? p : null;
      }
    }

    // Listener marker track (optional; a DearVR instance on a "Listener"-named track).
    if (data.listener && typeof data.listener === 'object') {
      const l = data.listener;
      const sx = sanitize(l.x, 0, 1), sy = sanitize(l.y, 0, 1), sz = sanitize(l.z, 0, 1);
      // Authored listener path (its automation envelope), for time-varying bake.
      const path = [];
      if (Array.isArray(l.path)) {
        for (const k of l.path) {
          if (!k || !Number.isFinite(k.t)) continue;
          const px = sanitize(k.x, 0, 1), py = sanitize(k.y, 0, 1), pz = sanitize(k.z, 0, 1);
          if (px === null || py === null || pz === null) continue;
          path.push({ t: k.t, x: px, y: py, z: pz });
        }
      }
      // Listener orientation paths (0-1): yaw from pan, pitch from volume.
      const yawPath = [];
      if (Array.isArray(l.yawPath)) {
        for (const k of l.yawPath) {
          if (!k || !Number.isFinite(k.t)) continue;
          const v = sanitize(k.v, 0, 1);
          if (v === null) continue;
          yawPath.push({ t: k.t, v });
        }
      }
      const pitchPath = [];
      if (Array.isArray(l.pitchPath)) {
        for (const k of l.pitchPath) {
          if (!k || !Number.isFinite(k.t)) continue;
          const v = sanitize(k.v, 0, 1);
          if (v === null) continue;
          pitchPath.push({ t: k.t, v });
        }
      }
      this.state.listener = {
        id: l.id || null,
        label: l.label || 'Listener',
        x: sx === null ? 0.5 : sx,
        y: sy === null ? 0.5 : sy,
        z: sz === null ? 0.5 : sz,
        path,
        yawPath,
        pitchPath
      };
    } else {
      this.state.listener = null;
    }

    // Scene config from the SceneCoordinator VST (authoritative in the .rpp).
    if (data.sceneConfig && typeof data.sceneConfig === 'object') {
      this.state.sceneConfig = data.sceneConfig;
    } else {
      this.state.sceneConfig = null;
    }

    // Detect object-set changes: the bridge writes the full instance set on every
    // write, so an id appearing/disappearing means a track (or dearVR instance)
    // was added or removed from the project. The first poll also counts as a
    // change so an early-connected viewer gets populated.
    let objectsChanged = this.knownIds === null || this.knownIds.size !== seen.size;
    if (!objectsChanged) {
      for (const id of seen) {
        if (!this.knownIds.has(id)) { objectsChanged = true; break; }
      }
    }
    this.knownIds = new Set(seen);

    // Objects no longer reported -> remove (the bridge reports the full set each
    // write, so absence means the track/instance was removed from the project).
    for (const id of this.state.objects.keys()) {
      if (!seen.has(id)) this.state.removeObject(id);
    }

    return { changed, colorChanged, transportChanged, playheadChanged, objectsChanged };
  }
}

module.exports = { FileSource };
