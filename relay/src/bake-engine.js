'use strict';

// ---------------------------------------------------------------------------
// Bake engine: computes the DearVR point lists from the scene model.
//
//   dearVR_i(t) = R_listener(t)⁻¹ · ( world_i(t) − P_listener(t) )
//
// The listener "tracks" an anchor (or group centroid) at a static offset and
// FACES the anchor (look-at). This module is the SINGLE transform
// implementation (the viewer preview and the bridge commit both use its output),
// so preview == commit.
//
// All coordinates are normalized 0–1 (center 0.5), matching DearVR.

const TOLERANCE = 0.0002; // decimation tolerance in normalized units

// ---- vector helpers ([x,y,z]) ----
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function len(a) { return Math.hypot(a[0], a[1], a[2]); }
function norm(a) {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}
function isFiniteVec(v) {
  return v && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

// Linear sample of a keyframe path {t,x,y,z}[] at time t (clamped).
function samplePath(path, t) {
  if (!path || path.length === 0) return null;
  if (t <= path[0].t) return path[0];
  if (t >= path[path.length - 1].t) return path[path.length - 1];
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    if (t >= a.t && t <= b.t) {
      const f = (b.t - a.t) > 1e-12 ? (t - a.t) / (b.t - a.t) : 0;
      return { t, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
    }
  }
  return path[path.length - 1];
}

// Look-at listener frame. Returns { right, up, forward } (world-space basis).
function listenerFrame(eye, target) {
  const dir = sub(target, eye);
  let forward = norm(dir);
  if (!isFiniteVec(forward) || len(forward) < 1e-9) forward = [0, 0, 1]; // degenerate: face +Z
  const worldUp = [0, 1, 0];
  let right = norm(cross(worldUp, forward));
  if (len(right) < 1e-9) right = [1, 0, 0]; // looking straight up/down
  const up = cross(forward, right);
  return { right, up, forward };
}

// world -> listener (inverse transform). dearVR = center + Rᵀ · (world − P).
// The center [0.5,0.5,0.5] maps the listener-relative offset back to DearVR 0-1 space.
function toListener(frame, pos, world) {
  const d = sub(world, pos);
  return [
    0.5 + dot(frame.right, d),
    0.5 + dot(frame.up, d),
    0.5 + dot(frame.forward, d)
  ];
}

// ---- listener target path ----
function deriveTargetPath(sceneModel) {
  const l = sceneModel.data.listener;
  if (l.mode === 'single' && l.anchor) {
    return sceneModel.getObjectWorld(l.anchor) || null;
  }
  if (l.mode === 'group' && (l.groupMembers || []).length) {
    const members = (l.groupMembers || [])
      .map((id) => sceneModel.getObjectWorld(id))
      .filter((p) => p && p.length > 0);
    if (members.length === 0) return null;
    return centroidPath(members);
  }
  return null;
}

function centroidPath(paths) {
  const times = new Set();
  paths.forEach((p) => p.forEach((k) => times.add(k.t)));
  return [...times].sort((a, b) => a - b).map((t) => {
    let x = 0, y = 0, z = 0, n = 0;
    for (const p of paths) {
      const s = samplePath(p, t);
      if (s) { x += s.x; y += s.y; z += s.z; n++; }
    }
    return n > 0 ? { t, x: x / n, y: y / n, z: z / n } : null;
  }).filter(Boolean);
}

// ---- decimation (error-bounded: keep a point if it deviates from the chord) ----
function pointToChordDist(p, a, b) {
  const ab = sub(b, a);
  const ap = sub(p, a);
  const abLen2 = dot(ab, ab);
  if (abLen2 < 1e-12) return len(ap);
  const t = Math.max(0, Math.min(1, dot(ap, ab) / abLen2));
  const closest = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
  return len(sub(p, closest));
}

function decimate(points, tol) {
  if (points.length <= 2) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const next = points[i + 1];
    const dev = pointToChordDist([points[i].x, points[i].y, points[i].z],
                                 [prev.x, prev.y, prev.z], [next.x, next.y, next.z]);
    if (dev > tol) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

// ---- main bake ----
function bake(sceneModel, tolerance) {
  const tol = tolerance || TOLERANCE;
  const l = sceneModel.data.listener;
  const off = [l.offset.x - 0.5, l.offset.y - 0.5, l.offset.z - 0.5];
  const targetPath = deriveTargetPath(sceneModel);

  const objects = {};
  for (const [id, obj] of Object.entries(sceneModel.data.objects)) {
    objects[id] = bakeObject(id, obj, targetPath, off, l, tol);
  }
  return { targetPath: targetPath || null, objects };
}

function bakeObject(id, obj, targetPath, off, listener, tol) {
  const mode = obj.mode || 'scene-fixed';
  const world = obj.world || [];
  if (world.length === 0) return { id, mode, points: [] };

  const isAnchor = (listener.anchor === id) || ((listener.groupMembers || []).includes(id));

  // unified time grid: world keyframes + target-path keyframes
  const times = new Set();
  world.forEach((k) => times.add(k.t));
  if (targetPath) targetPath.forEach((k) => times.add(k.t));
  const grid = [...times].sort((a, b) => a - b);

  const raw = [];
  for (const t of grid) {
    const wp = samplePath(world, t);
    if (!wp) continue;
    const w = [wp.x, wp.y, wp.z];
    if (!isFiniteVec(w)) continue; // finite guard

    let dearVR;
    if (mode === 'fluid-ride') {
      // rides the listener: DearVR = authored world (no transform)
      dearVR = w;
    } else if (targetPath) {
      const tp = samplePath(targetPath, t);
      if (!tp) continue;
      const target = [tp.x, tp.y, tp.z];
      const eye = add(target, off);
      const frame = listenerFrame(eye, target);
      dearVR = toListener(frame, eye, w);
    } else {
      // no tracking: identity transform
      dearVR = w;
    }

    if (!isFiniteVec(dearVR)) continue; // finite guard
    raw.push({ t, x: dearVR[0], y: dearVR[1], z: dearVR[2] });
  }

  return { id, mode, isAnchor, points: decimate(raw, tol) };
}

// ---------------------------------------------------------------------------
// Static preview: transform the CURRENT object positions by a listener config,
// without time-varying motion. Used by the viewer's dry-run preview (#18).
//   objects        : { id: { x, y, z } }  (current positions, normalized 0-1)
//   listenerConfig : { mode, anchor, offset: {x,y,z}, groupMembers }
// Returns { anchorPos, listenerPos, objects: {id: {x,y,z}} }
// ---------------------------------------------------------------------------
function previewFromPositions(objects, listenerConfig) {
  const l = listenerConfig || { mode: 'none', anchor: null, offset: { x: 0.5, y: 0.5, z: 0.5 }, groupMembers: [] };
  const off = [l.offset.x - 0.5, l.offset.y - 0.5, l.offset.z - 0.5];

  let anchorPos = null;
  if (l.mode === 'single' && l.anchor && objects[l.anchor]) {
    anchorPos = [objects[l.anchor].x, objects[l.anchor].y, objects[l.anchor].z];
  } else if (l.mode === 'group' && (l.groupMembers || []).length) {
    const members = (l.groupMembers || []).filter((id) => objects[id]);
    if (members.length) {
      let sx = 0, sy = 0, sz = 0;
      members.forEach((id) => { sx += objects[id].x; sy += objects[id].y; sz += objects[id].z; });
      anchorPos = [sx / members.length, sy / members.length, sz / members.length];
    }
  }

  const listenerPos = anchorPos ? add(anchorPos, off) : null;
  const frame = (anchorPos && listenerPos) ? listenerFrame(listenerPos, anchorPos) : null;

  const result = {};
  for (const [id, o] of Object.entries(objects)) {
    if (!frame) {
      result[id] = { x: o.x, y: o.y, z: o.z }; // no tracking: identity
    } else {
      const d = toListener(frame, listenerPos, [o.x, o.y, o.z]);
      result[id] = { x: d[0], y: d[1], z: d[2] };
    }
  }
  return { anchorPos, listenerPos, objects: result };
}

// ---------------------------------------------------------------------------
// Teleport detection: a step larger than `threshold` (normalized units) between
// consecutive keyframes is a discontinuity (the listener teleports, producing a
// step in every object at once). Returns { index, distance } or null.
// ---------------------------------------------------------------------------
function detectTeleport(path, threshold) {
  const tol = threshold || 0.25;
  if (!path || path.length < 2) return null;
  for (let i = 1; i < path.length; i++) {
    const dx = path[i].x - path[i - 1].x;
    const dy = path[i].y - path[i - 1].y;
    const dz = path[i].z - path[i - 1].z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > tol) return { index: i, distance: d };
  }
  return null;
}

module.exports = { bake, bakeObject, deriveTargetPath, listenerFrame, toListener, decimate, samplePath, previewFromPositions, detectTeleport, TOLERANCE };
