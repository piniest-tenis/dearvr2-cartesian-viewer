'use strict';

// Bake engine test: hand-verifiable transform cases (fixed / dynamic / tracked-single).
const path = require('path');
const os = require('os');
const { SceneModel } = require('../src/scene-model');
const { bake, decimate } = require('../src/bake-engine');

const sm = new SceneModel(path.join(os.tmpdir(), 'dearvr-monitor', 'bake-test.json'));

// Listener path: moves +X over 0..1s (so it FACES +X by velocity).
const listenerPath = [
  { t: 0, x: 0.5, y: 0.5, z: 0.5 },
  { t: 1, x: 0.7, y: 0.5, z: 0.5 }
];

sm.ensureObject('{fixed}', 'Fixed');
sm.setObjectMode('{fixed}', 'fixed');
sm.setObjectWorld('{fixed}', [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }]);

sm.ensureObject('{tracked}', 'Tracked');
sm.setObjectMode('{tracked}', 'tracked-single');
sm.setObjectOffset('{tracked}', { x: 0.5, y: 0.5, z: 0.7 });

sm.ensureObject('{dyn}', 'Dyn');
sm.setObjectMode('{dyn}', 'dynamic');
sm.setObjectWorld('{dyn}', [{ t: 0, x: 0.9, y: 0.9, z: 0.9 }]);

const result = bake(sm, listenerPath);

let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

// Fixed object at world (0.5,0.5,0.5); listener moves +X to 0.7 facing +X.
// The object ends up BEHIND the listener -> dearVR Z = 0.3 (0.5 - 0.2).
const fixed = result.objects['{fixed}'].points;
check('fixed has 2 points', fixed.length === 2);
check('fixed t1 Z = 0.3 (behind moving listener)', Math.abs(fixed[fixed.length - 1].z - 0.3) < 1e-4);

// Tracked-single: constant dearVR = its offset.
const tracked = result.objects['{tracked}'].points;
check('tracked is a single point', tracked.length === 1);
check('tracked Z = 0.7 (offset)', Math.abs(tracked[0].z - 0.7) < 1e-6);

// Dynamic: no points (untouched).
check('dynamic emits no points', result.objects['{dyn}'].points.length === 0);

// Finite guard: NaN world -> skipped.
sm.ensureObject('{bad}', 'Bad');
sm.setObjectMode('{bad}', 'fixed');
sm.setObjectWorld('{bad}', [{ t: 0, x: NaN, y: 0.5, z: 0.5 }]);
const r2 = bake(sm, listenerPath);
check('NaN world rejected', r2.objects['{bad}'].points.length === 0);

// Decimation: collinear points collapse to 2.
const dec = decimate([
  { t: 0, x: 0, y: 0, z: 0 },
  { t: 1, x: 0.1, y: 0, z: 0 },
  { t: 2, x: 0.2, y: 0, z: 0 },
  { t: 3, x: 0.3, y: 0, z: 0 }
], 0.0002);
check('collinear decimated to 2', dec.length === 2);

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
