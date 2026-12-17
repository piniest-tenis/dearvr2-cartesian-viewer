'use strict';

// ---------------------------------------------------------------------------
// Bake engine: computes the DearVR point lists from the scene model.
//
//   dearVR_i(t) = R_listener(t)⁻¹ · ( world_i(t) − P_listener(t) )
//
// The listener path P_listener(t) is AUTHORED on the Listener track (its dearVR
// X/Y/Z automation). The listener FACES its direction of motion (velocity-derived).
// This module is the SINGLE transform implementation (the viewer preview and the
// bridge commit both use its output), so preview == commit.
//
// Per-object status (spec §3):
//   - fixed          : world pinned  -> dearVR = R⁻¹·(world − P) + center
//   - dynamic        : authored, free -> no bake (untouched)
//   - tracked-single : bound to listener at a listener-local offset -> dearVR = offset (constant)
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

// Listener facing at time t, derived from path velocity. Holds the last facing
// across degenerate (zero-velocity) stretches; returns null if never resolvable.
function velocityFacing(path, t, lastFacing) {
  if (!path || path.length === 0) return lastFacing || null;
  let prev = null, next = null;
  for (const k of path) {
    if (k.t < t) prev = k;
    else { next = k; break; }
  }
  let v;
  if (prev && next && next.t > prev.t) {
    v = [(next.x - prev.x) / (next.t - prev.t), (next.y - prev.y) / (next.t - prev.t), (next.z - prev.z) / (next.t - prev.t)];
  } else if (path.length >= 2) {
    const a = path[0], b = path[path.length - 1];
    v = [b.x - a.x, b.y - a.y, b.z - a.z];
  } else {
    return lastFacing || null;
  }
  const fwd = norm(v);
  if (len(fwd) < 1e-9) return lastFacing || null;
  return frameFromForward(fwd);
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

// listener-local -> world (forward transform). world = P + R · local.
function listenerToWorld(frame, P, local) {
  return [
    P[0] + frame.right[0] * local[0] + frame.up[0] * local[1] + frame.forward[0] * local[2],
    P[1] + frame.right[1] * local[0] + frame.up[1] * local[1] + frame.forward[1] * local[2],
    P[2] + frame.right[2] * local[0] + frame.up[2] * local[1] + frame.forward[2] * local[2]
  ];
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
// listenerPath: [{t,x,y,z}...] — the authored Listener track path (time-varying).
function bake(sceneModel, listenerPath, tolerance) {
  const tol = tolerance || TOLERANCE;
  const path = listenerPath || null;
  const objects = {};
  for (const [id, obj] of Object.entries(sceneModel.data.objects)) {
    objects[id] = bakeObject(id, obj, path, tol);
  }
  return { listenerPath: path || null, objects };
}

function bakeObject(id, obj, listenerPath, tol) {
  const mode = obj.mode || 'fixed';

  // dynamic: authored automation is left untouched.
  if (mode === 'dynamic') return { id, mode, points: [] };

  // tracked-single: bound to the listener at a listener-local offset.
  // dearVR is already listener-relative, so its automation is a constant = offset.
  if (mode === 'tracked-single') {
    const off = obj.offset || { x: 0.5, y: 0.5, z: 0.5 };
    if (!isFiniteVec([off.x, off.y, off.z])) return { id, mode, points: [] };
    const t0 = (listenerPath && listenerPath.length) ? listenerPath[0].t : 0;
    return { id, mode, points: [{ t: t0, x: off.x, y: off.y, z: off.z }] };
  }

  // fixed (default): world-pinned.
  const world = obj.world || [];
  if (world.length === 0) return { id, mode, points: [] };

  // No listener motion -> identity transform (dearVR = world).
  if (!listenerPath || listenerPath.length === 0) {
    return { id, mode, points: world.map((k) => ({ t: k.t, x: k.x, y: k.y, z: k.z })) };
  }

  // Unified time grid: world keyframes + listener-path keyframes.
  const times = new Set();
  world.forEach((k) => times.add(k.t));
  listenerPath.forEach((k) => times.add(k.t));
  const grid = [...times].sort((a, b) => a - b);

  let lastFacing = null;
  const raw = [];
  for (const t of grid) {
    const wp = samplePath(world, t);
    if (!wp) continue;
    const w = [wp.x, wp.y, wp.z];
    if (!isFiniteVec(w)) continue;
    const lp = samplePath(listenerPath, t);
    if (!lp) continue;
    const P = [lp.x, lp.y, lp.z];
    if (!isFiniteVec(P)) continue;
    const frame = velocityFacing(listenerPath, t, lastFacing) || frameFromForward([0, 0, 1]);
    lastFacing = frame;
    const dearVR = toListener(frame, P, w);
    if (!isFiniteVec(dearVR)) continue;
    raw.push({ t, x: dearVR[0], y: dearVR[1], z: dearVR[2] });
  }

  return { id, mode, points: decimate(raw, tol) };
}

// ---------------------------------------------------------------------------
// Static preview: dry-run at the CURRENT listener position (no time-varying
// motion). Returns the dearVR positions each object would be baked to.
//   sceneModel   : SceneModel instance
//   positions    : { id: { x, y, z } }  (current dearVR positions, normalized 0-1)
//   listenerPos  : [x, y, z] or null (the Listener track's current position)
// Returns { listenerPos, objects: {id: {x,y,z}} }
// ---------------------------------------------------------------------------
function previewFromPositions(sceneModel, positions, listenerPos) {
  const P = listenerPos && listenerPos.length === 3 ? listenerPos : null;
  // Static preview has no velocity; use an identity-facing frame (world +Z).
  const frame = frameFromForward([0, 0, 1]);

  const objects = {};
  for (const [id, o] of Object.entries(positions || {})) {
    const obj = sceneModel.data.objects[id];
    const mode = obj ? obj.mode : 'fixed';
    if (mode === 'dynamic') continue; // unchanged — no ghost
    if (mode === 'tracked-single') {
      const off = obj.offset || { x: 0.5, y: 0.5, z: 0.5 };
      objects[id] = { x: off.x, y: off.y, z: off.z };
    } else {
      const world = (obj && obj.world && obj.world.length) ? obj.world[0] : null;
      if (!world || !P) { objects[id] = { x: o.x, y: o.y, z: o.z }; continue; }
      const d = toListener(frame, P, [world.x, world.y, world.z]);
      objects[id] = { x: d[0], y: d[1], z: d[2] };
    }
  }
  return { listenerPos: P, objects };
}

// ---------------------------------------------------------------------------
// World positions: where each object sits in world space at the CURRENT listener
// position + facing (for the viewer's World view). Fixed objects show their
// pinned world position; tracked-single show P + R·offset; dynamic show
// P + R·(dearVR − center).
// ---------------------------------------------------------------------------
function worldPositions(sceneModel, positions, listenerPath, listenerPos, playhead) {
  const P = listenerPos && listenerPos.length === 3 && isFiniteVec(listenerPos) ? listenerPos : null;
  const t = Number.isFinite(playhead) ? playhead : (listenerPath && listenerPath.length ? listenerPath[0].t : 0);
  let facing = null;
  if (P && listenerPath && listenerPath.length > 0) facing = velocityFacing(listenerPath, t, null);
  const frame = facing || frameFromForward([0, 0, 1]);

  const objects = {};
  for (const [id, o] of Object.entries(positions || {})) {
    const obj = sceneModel.data.objects[id];
    const mode = obj ? obj.mode : 'fixed';
    if (mode === 'fixed') {
      const world = (obj && obj.world && obj.world.length) ? obj.world[0] : null;
      objects[id] = world ? { x: world.x, y: world.y, z: world.z } : { x: o.x, y: o.y, z: o.z };
    } else if (mode === 'tracked-single') {
      const off = obj.offset || { x: 0.5, y: 0.5, z: 0.5 };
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
  return { listenerPos: P, listenerForward: facing ? facing.forward : null, objects };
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
  bake, bakeObject, previewFromPositions, worldPositions, detectTeleport,
  frameFromForward, velocityFacing, toListener, listenerToWorld, samplePath, decimate, TOLERANCE
};
