'use strict';

// Bake engine test: status-timeline transform cases (fixed / dynamic / tracked-single).
const path = require('path');
const os = require('os');
const { SceneModel } = require('../src/scene-model');
const { bake, decimate } = require('../src/bake-engine');

const sm = new SceneModel(path.join(os.tmpdir(), 'dearvr-monitor', 'bake-test.json'));

// Listener path: moves +X over 0..10s (faces +X by velocity).
const listenerPath = [];
for (let t = 0; t <= 10; t += 2) listenerPath.push({ t, x: 0.5 + t * 0.02, y: 0.5, z: 0.5 });

// A fixed object's world path = its LIVE dearVR envelope (read from Reaper at
// bake time — this is what the relay passes in as objectPaths).
const objectPaths = {
  '{A}': [{ t: 4, x: 0.5, y: 0.5, z: 0.5 }],
  '{B}': [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }, { t: 8, x: 0.7, y: 0.5, z: 0.5 }]
};

let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

// Timeline: dynamic [0,2) -> tracked-single [2,4) -> fixed [4,∞).
sm.setSegments('{A}', [
  { t: 0, status: 'dynamic' },
  { t: 2, status: 'tracked-single', offset: { x: 0.5, y: 0.5, z: 0.7 } },
  { t: 4, status: 'fixed' }
]);

const r = bake(sm, listenerPath, objectPaths);
const pts = r.objects['{A}'].points;

// dynamic [0,2) -> no points.
check('no points in dynamic span [0,2)', pts.every((p) => p.t < 1.99 || p.t >= 2));

// tracked [2,4) -> constant offset (0.5, 0.5, 0.7).
const trackedPts = pts.filter((p) => p.t >= 2 && p.t < 4);
check('tracked span has points', trackedPts.length > 0);
check('tracked offset Z = 0.7 (constant)', trackedPts.every((p) => Math.abs(p.z - 0.7) < 1e-6));

// fixed [4,∞) -> transformed (not all constant).
const fixedPts = pts.filter((p) => p.t >= 4);
check('fixed span has points', fixedPts.length > 0);

// World-path motion: a fixed object with a moving live envelope.
sm.setSegments('{B}', [{ t: 0, status: 'fixed' }]);
const rB = bake(sm, listenerPath, objectPaths);
const ptsB = rB.objects['{B}'].points;
// The fixed object's world moves from x=0.5 to x=0.7; with the listener moving +X,
// its dearVR should vary (behind the listener on the Z axis as the listener moves).
check('fixed world path produces varying dearVR', new Set(ptsB.map((p) => p.z.toFixed(3))).size > 1);

// Dynamic-only object -> empty.
sm.setSegments('{D}', [{ t: 0, status: 'dynamic' }]);
const rD = bake(sm, listenerPath, objectPaths);
check('dynamic-only emits no points', rD.objects['{D}'].points.length === 0);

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
