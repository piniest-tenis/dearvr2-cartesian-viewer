'use strict';

// Bake engine test: hand-verifiable transform cases.
const path = require('path');
const os = require('os');
const { SceneModel } = require('../src/scene-model');
const { bake } = require('../src/bake-engine');

const sm = new SceneModel(path.join(os.tmpdir(), 'dearvr-monitor', 'bake-test.json'));

// Listener tracks "Fipa" (stationary at origin), offset Z = 0.0 -> -0.5 in scene
// (listener sits 0.5 behind the anchor, facing +Z toward it).
sm.setListenerMode('single');
sm.setListenerAnchor('{fipa}');
sm.setListenerOffset(0.5, 0.5, 0.0);

sm.ensureObject('{fipa}', 'Fipa');
sm.setObjectMode('{fipa}', 'tracked-anchor');
sm.setObjectWorld('{fipa}', [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }]);

sm.ensureObject('{clock}', 'Clock');
sm.setObjectMode('{clock}', 'scene-fixed');
sm.setObjectWorld('{clock}', [{ t: 0, x: 0.6, y: 0.5, z: 0.5 }]);

sm.ensureObject('{ride}', 'Ride');
sm.setObjectMode('{ride}', 'fluid-ride');
sm.setObjectWorld('{ride}', [{ t: 0, x: 0.7, y: 0.5, z: 0.5 }]);

const result = bake(sm);

let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

// Clock (scene-fixed) at [0.6,0.5,0.5], listener at [0.5,0.5,0] facing +Z.
//   offset = [0.1, 0, 0.5]; dearVR = 0.5 + [0.1, 0, 0.5] = [0.6, 0.5, 1.0]
const clock = result.objects['{clock}'].points[0];
check('clock X = 0.6', Math.abs(clock.x - 0.6) < 1e-6);
check('clock Y = 0.5', Math.abs(clock.y - 0.5) < 1e-6);
check('clock Z = 1.0', Math.abs(clock.z - 1.0) < 1e-6);

// Ride (fluid-ride) is untouched.
const ride = result.objects['{ride}'].points[0];
check('ride X = 0.7 (untouched)', Math.abs(ride.x - 0.7) < 1e-6);
check('ride Y = 0.5 (untouched)', Math.abs(ride.y - 0.5) < 1e-6);
check('ride Z = 0.5 (untouched)', Math.abs(ride.z - 0.5) < 1e-6);

// Anchor (tracked-anchor) flattens to the constant offset: 0.5 + [0, 0, 0.5] = [0.5, 0.5, 1.0]
const fipa = result.objects['{fipa}'].points[0];
check('anchor X = 0.5 (offset)', Math.abs(fipa.x - 0.5) < 1e-6);
check('anchor Z = 1.0 (offset)', Math.abs(fipa.z - 1.0) < 1e-6);

// Finite guard: NaN world -> skipped.
sm.ensureObject('{bad}', 'Bad');
sm.setObjectMode('{bad}', 'scene-fixed');
sm.setObjectWorld('{bad}', [{ t: 0, x: NaN, y: 0.5, z: 0.5 }]);
const r2 = bake(sm);
check('NaN world rejected', r2.objects['{bad}'].points.length === 0);

// Decimation: collinear points collapse to 2.
sm.ensureObject('{line}', 'Line');
sm.setObjectMode('{line}', 'fluid-ride');
sm.setObjectWorld('{line}', [
  { t: 0, x: 0.5, y: 0.5, z: 0.5 },
  { t: 1, x: 0.6, y: 0.5, z: 0.5 },
  { t: 2, x: 0.7, y: 0.5, z: 0.5 },
  { t: 3, x: 0.8, y: 0.5, z: 0.5 }
]);
const r3 = bake(sm);
check('collinear decimated to 2', r3.objects['{line}'].points.length === 2);

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
