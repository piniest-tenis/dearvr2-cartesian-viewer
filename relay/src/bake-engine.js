'use strict';

// ---------------------------------------------------------------------------
// Bake engine: computes the DearVR point lists from the scene model.
//
//   dearVR_i(t) = R_listener(t)⁻¹ · ( world_i(t) − P_listener(t) )
//
// The listener path P_listener(t) is AUTHORED on the Listener track (its dearVR
// X/Y/Z automation). Orientation is authored on the listener track's PAN (yaw)
// and WIDTH (pitch) envelopes. This module is the SINGLE transform implementation
// (the viewer preview and the bridge commit both use its output), so
// preview == commit.
//
// Per-object status (spec §3):
//   - fixed          : world-anchored — its LIVE dearVR envelope IS its world
//                      path (authored with the listener at the origin)
//                      -> dearVR = R⁻¹·(world − P)
//   - dynamic        : listener-relative -> no bake (untouched)
//   - tracked-single : bound to listener at a listener-local offset -> dearVR = offset (constant)
//
// All coordinates are normalized 0–1 (center 0.5), matching DearVR.
//
// SAMPLING: R⁻¹·(w − P) is nonlinear whenever the listener both moves and
// rotates, so evaluating only at keyframes and letting Reaper interpolate is
// wrong (a straight chord between two baked points is not the true curve). The
// bake therefore dense-samples the transform at SAMPLE_STEP_SEC, then simplifies
// the result with an error-bounded RDP pass — quick movements produce large
// deviations and are kept, clean (near-linear) motion collapses to its
// endpoints. The writeback inserts these points with LINEAR shape (shape 0).

const TOLERANCE = 0.001;        // RDP simplification tolerance, normalized units (~3 cm in a 30 m space)
const SAMPLE_STEP_SEC = 0.05;   // dense transform sampling interval (50 ms)

// ---- vector helpers ([x,y,z]) ----
function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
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

// Orthonormal listener frame from a forward direction. Returns { right, up, forward }.
function frameFromForward(fwd) {
  let forward = norm(fwd);
  if (!isFiniteVec(forward) || len(forward) < 1e-9) forward = [0, 0, 1]; // world +Z
  const worldUp = [0, 1, 0];
  let right = norm(cross(worldUp, forward));
  if (len(right) < 1e-9) right = [1, 0, 0]; // looking straight up/down
  const up = cross(forward, right);
  return { right, up, forward };
}

// Listener orientation = yaw (pan) + pitch (width), both normalized 0-1 with
// 0.5 = neutral. yaw: (n-0.5)*360 deg around +Y. pitch: (n-0.5)*180 deg around
// the local right axis. 0.5/0.5 = forward +Z, level.
function facingForward(yawNorm, pitchNorm) {
  const yaw = ((Number.isFinite(yawNorm) ? yawNorm : 0.5) - 0.5) * 2 * Math.PI;
  const pitch = ((Number.isFinite(pitchNorm) ? pitchNorm : 0.5) - 0.5) * Math.PI;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  return [sy * cp, sp, cy * cp];
}

// Linear sample of a scalar path {t,v}[] at time t.
function sampleScalar(path, t, def) {
  if (!path || path.length === 0) return def === undefined ? 0 : def;
  if (t <= path[0].t) return path[0].v;
  if (t >= path[path.length - 1].t) return path[path.length - 1].v;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i], b = path[i + 1];
    if (t >= a.t && t <= b.t) {
      const f = (b.t - a.t) > 1e-12 ? (t - a.t) / (b.t - a.t) : 0;
      return a.v + (b.v - a.v) * f;
    }
  }
  return path[path.length - 1].v;
}

// Listener orientation frame at time t, from the pan- and width-encoded paths.
function resolveFacing(yawPath, pitchPath, t) {
  const yaw = sampleScalar(yawPath, t, 0.5);
  const pitch = sampleScalar(pitchPath, t, 0.5);
  return frameFromForward(facingForward(yaw, pitch));
}

// world -> listener (inverse transform). dearVR = center + Rᵀ · (world − P).
function toListener(frame, pos, world) {
  const d = sub(world, pos);
  return [
    0.5 + dot(frame.right, d),
    0.5 + dot(frame.up, d),
    0.5 + dot(frame.forward, d)
  ];
}

// listener-local -> world (forward transform). world = P + R · local.
function listenerToWorld(frame, P, local) {
  return [
    P[0] + frame.right[0] * local[0] + frame.up[0] * local[1] + frame.forward[0] * local[2],
    P[1] + frame.right[1] * local[0] + frame.up[1] * local[1] + frame.forward[1] * local[2],
    P[2] + frame.right[2] * local[0] + frame.up[2] * local[1] + frame.forward[2] * local[2]
  ];
}

// ---- decimation (error-bounded RDP) ----
// Perpendicular distance of point p from the segment a→b, measured in xyz at the
// time p.t along that segment (i.e. "how far is p from where linear interpolation
// between the kept endpoints says it should be"). Fast position changes deviate
// strongly and are kept; near-collinear runs collapse to their endpoints.
function pointToChordDist(p, a, b) {
  const span = b.t - a.t;
  const f = span > 1e-12 ? Math.max(0, Math.min(1, (p.t - a.t) / span)) : 0;
  const ex = a.x + (b.x - a.x) * f;
  const ey = a.y + (b.y - a.y) * f;
  const ez = a.z + (b.z - a.z) * f;
  return Math.hypot(p.x - ex, p.y - ey, p.z - ez);
}

function decimate(points, tol) {
  if (!points || points.length <= 2) return points;
  const keep = new Array(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    let maxDist = -1, maxIdx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = pointToChordDist(points[i], points[lo], points[hi]);
      if (d > maxDist) { maxDist = d; maxIdx = i; }
    }
    if (maxDist > tol && maxIdx !== -1) {
      keep[maxIdx] = true;
      stack.push([lo, maxIdx], [maxIdx, hi]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

// True when the listener never moves or rotates AND sits at the origin: a fixed
// object's dearVR is already its world position, so no re-expression (and no
// destructive envelope rewrite) is needed.
function listenerInertAtOrigin(listenerPath, yawPath, pitchPath) {
  if (!listenerPath || listenerPath.length === 0) return true;
  const p0 = listenerPath[0];
  for (const k of listenerPath) {
    if (Math.abs(k.x - p0.x) > 1e-9 || Math.abs(k.y - p0.y) > 1e-9 || Math.abs(k.z - p0.z) > 1e-9) return false;
  }
  if (Math.abs(p0.x - 0.5) > 1e-9 || Math.abs(p0.y - 0.5) > 1e-9 || Math.abs(p0.z - 0.5) > 1e-9) return false;
  const neutral = (path) => !path || path.length === 0 || path.every((k) => Math.abs(k.v - 0.5) < 1e-9);
  return neutral(yawPath) && neutral(pitchPath);
}

// ---- main bake ----
// listenerPath: [{t,x,y,z}...] — the authored Listener track path (time-varying).
// objectPaths:  { id: [{t,x,y,z}...] } — each object's LIVE dearVR envelope (a
//               fixed object's world path; read from Reaper at bake time).
// yawPath:      [{t,v}...] — the listener's yaw (0-1, from its pan envelope).
// pitchPath:    [{t,v}...] — the listener's pitch (0-1, from its width envelope).
// startTime/endTime: when set, the bake only writes within [startTime, endTime].
// The listener path is passed through whole — bakeObject clamps to the range
// while still sampling the full path (so boundary keyframes remain available).
function bake(sceneModel, listenerPath, objectPaths, yawPath, pitchPath, tolerance, startTime, endTime) {
  const tol = tolerance || TOLERANCE;
  const objects = {};
  for (const [id, obj] of Object.entries(sceneModel.data.objects)) {
    objects[id] = bakeObject(sceneModel, id, obj, listenerPath, objectPaths, yawPath, pitchPath, tol, startTime, endTime);
  }
  return { listenerPath, objects };
}

function bakeObject(sceneModel, id, obj, listenerPath, objectPaths, yawPath, pitchPath, tol, startTime, endTime) {
  const st = (startTime === undefined || startTime === null || Number.isNaN(startTime)) ? null : startTime;
  const et = (endTime === undefined || endTime === null || Number.isNaN(endTime)) ? null : endTime;
  const status = (obj && obj.status) || 'dynamic';
  const raw = [];

  if (status === 'tracked-single') {
    const off = (obj && obj.offset) || { x: 0.5, y: 0.5, z: 0.5 };
    if (isFiniteVec([off.x, off.y, off.z])) {
      const t0 = st !== null ? st : 0;
      raw.push({ t: t0, x: off.x, y: off.y, z: off.z });
      if (et !== null && et > t0) raw.push({ t: et, x: off.x, y: off.y, z: off.z });
    }
  } else if (status === 'fixed') {
    // fixed: the object's LIVE dearVR envelope IS its world path (authored with
    // the listener at the origin). No snapshot — read at bake time.
    const world = (objectPaths && Array.isArray(objectPaths[id])) ? objectPaths[id] : [];
    if (world.length > 0 && listenerPath && listenerPath.length > 0 && !listenerInertAtOrigin(listenerPath, yawPath, pitchPath)) {
      // Every breakpoint within [st, et] (listener path, world path, yaw, pitch),
      // plus the range bounds. Dense-sample between them at SAMPLE_STEP_SEC so the
      // nonlinear R⁻¹·(w − P) is captured, then decimate.
      const breakpoints = [];
      const push = (t) => {
        if (!Number.isFinite(t)) return;
        if (st !== null && t < st - 1e-9) return;
        if (et !== null && t > et + 1e-9) return;
        breakpoints.push(t);
      };
      listenerPath.forEach((k) => push(k.t));
      world.forEach((k) => push(k.t));
      (yawPath || []).forEach((k) => push(k.t));
      (pitchPath || []).forEach((k) => push(k.t));
      if (st !== null) breakpoints.push(st);
      if (et !== null) breakpoints.push(et);

      if (breakpoints.length > 0) {
        const t0 = Math.min(...breakpoints);
        const t1 = Math.max(...breakpoints);
        const times = new Set();
        for (let t = t0; t <= t1 + 1e-9; t += SAMPLE_STEP_SEC) times.add(t);
        times.add(t1);
        for (const t of breakpoints) times.add(t);
        const grid = [...times].sort((a, b) => a - b);

        for (const t of grid) {
          const wp = samplePath(world, t);
          if (!wp) continue;
          const w = [wp.x, wp.y, wp.z];
          if (!isFiniteVec(w)) continue;
          const lp = samplePath(listenerPath, t);
          if (!lp) continue;
          const P = [lp.x, lp.y, lp.z];
          if (!isFiniteVec(P)) continue;
          const frame = resolveFacing(yawPath, pitchPath, t);
          const dearVR = toListener(frame, P, w);
          if (!isFiniteVec(dearVR)) continue;
          raw.push({ t, x: dearVR[0], y: dearVR[1], z: dearVR[2] });
        }
      }
    }
  }
  // dynamic: no points (authored automation left untouched).

  return { id, mode: status, points: decimate(raw, tol) };
}

// ---------------------------------------------------------------------------
// World positions: where each object sits in world space at the CURRENT listener
// position + facing (for the viewer's World view). Fixed objects are drawn at
// their LIVE dearVR (== world, authored at the origin); tracked-single show
// P + R·offset; dynamic show P + R·(dearVR − center).
// ---------------------------------------------------------------------------
function worldPositions(sceneModel, positions, listenerPath, listenerPos, yawPath, pitchPath, playhead) {
  const P = listenerPos && listenerPos.length === 3 && isFiniteVec(listenerPos) ? listenerPos : null;
  const t = Number.isFinite(playhead) ? playhead : (listenerPath && listenerPath.length ? listenerPath[0].t : 0);
  const frame = resolveFacing(yawPath, pitchPath, t);

  const objects = {};
  for (const [id, o] of Object.entries(positions || {})) {
    const r = sceneModel.resolve(id);
    if (r.status === 'fixed') {
      objects[id] = { x: o.x, y: o.y, z: o.z }; // live dearVR == world
    } else if (r.status === 'tracked-single') {
      const off = r.offset || { x: 0.5, y: 0.5, z: 0.5 };
      if (P) {
        const w = listenerToWorld(frame, P, [off.x - 0.5, off.y - 0.5, off.z - 0.5]);
        objects[id] = { x: w[0], y: w[1], z: w[2] };
      } else {
        objects[id] = { x: off.x, y: off.y, z: off.z };
      }
    } else { // dynamic
      if (P) {
        const w = listenerToWorld(frame, P, [o.x - 0.5, o.y - 0.5, o.z - 0.5]);
        objects[id] = { x: w[0], y: w[1], z: w[2] };
      } else {
        objects[id] = { x: o.x, y: o.y, z: o.z };
      }
    }
  }
  return { listenerPos: P, listenerForward: frame ? frame.forward : null, objects };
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

module.exports = {
  bake, bakeObject, worldPositions, detectTeleport,
  frameFromForward, facingForward, sampleScalar, resolveFacing, toListener, listenerToWorld, samplePath, decimate, TOLERANCE, SAMPLE_STEP_SEC
};
