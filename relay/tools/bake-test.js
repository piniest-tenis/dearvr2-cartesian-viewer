'use strict';

// Bake engine test: per-object status transform cases (fixed / dynamic / tracked-single).
const path = require('path');
const os = require('os');
const { SceneModel } = require('../src/scene-model');
const { bake, decimate } = require('../src/bake-engine');

const sm = new SceneModel(path.join(os.tmpdir(), 'dearvr-monitor', 'bake-test.json'));

// Listener path: moves +X over 0..10s.
const listenerPath = [];
for (let t = 0; t <= 10; t += 2) listenerPath.push({ t, x: 0.5 + t * 0.02, y: 0.5, z: 0.5 });

// Listener orientation paths (0-1): yaw from pan, pitch from width (both neutral).
const yawPath = [{ t: 0, v: 0.5 }, { t: 10, v: 0.5 }];
const pitchPath = [{ t: 0, v: 0.5 }, { t: 10, v: 0.5 }];

// A fixed object's world path = its LIVE dearVR envelope (read from Reaper).
const objectPaths = {
  '{A}': [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }],
  '{B}': [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }, { t: 8, x: 0.7, y: 0.5, z: 0.5 }]
};

let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

// dynamic -> no points (authored automation left untouched).
sm.setStatus('{A}', 'dynamic');
let r = bake(sm, listenerPath, objectPaths, yawPath, pitchPath);
check('dynamic emits no points', r.objects['{A}'].points.length === 0);

// tracked-single -> constant offset.
sm.setStatus('{A}', 'tracked-single');
sm.setOffset('{A}', { x: 0.5, y: 0.5, z: 0.7 });
r = bake(sm, listenerPath, objectPaths, yawPath, pitchPath);
const trkPts = r.objects['{A}'].points;
check('tracked has points', trkPts.length > 0);
check('tracked offset Z = 0.7 (constant)', trkPts.every((p) => Math.abs(p.z - 0.7) < 1e-6));

// fixed -> transformed (varying as the listener moves).
sm.setStatus('{A}', 'fixed');
r = bake(sm, listenerPath, objectPaths, yawPath, pitchPath);
check('fixed has points', r.objects['{A}'].points.length > 0);

// Fixed world-path motion: a moving live envelope produces varying dearVR.
sm.setStatus('{B}', 'fixed');
r = bake(sm, listenerPath, objectPaths, yawPath, pitchPath);
const ptsB = r.objects['{B}'].points;
check('fixed world path produces varying dearVR', new Set(ptsB.map((p) => p.x.toFixed(3))).size > 1);

// decimation direct.
const dec = decimate([
  { t: 0, x: 0, y: 0, z: 0 },
  { t: 1, x: 0.1, y: 0, z: 0 },
  { t: 2, x: 0.2, y: 0, z: 0 },
  { t: 3, x: 0.3, y: 0, z: 0 }
], 0.0002);
check('collinear decimated to 2', dec.length === 2);

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
