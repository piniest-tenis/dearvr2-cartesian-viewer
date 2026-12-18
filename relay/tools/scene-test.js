'use strict';

// Scene model round-trip test (status timeline).
const path = require('path');
const os = require('os');
const { SceneModel } = require('../src/scene-model');

const file = path.join(os.tmpdir(), 'dearvr-monitor', 'scene-test.json');
let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

const sm = new SceneModel(file);
sm.setSegments('{guid1}', [
  { t: 0, status: 'dynamic' },
  { t: 10, status: 'tracked-single', offset: { x: 0.5, y: 0.5, z: 0.7 } },
  { t: 20, status: 'fixed', world: [{ t: 20, x: 0.5, y: 0.5, z: 0.5 }, { t: 25, x: 0.6, y: 0.5, z: 0.5 }] }
]);
sm.setFingerprint('{guid1}', 'abc123');
sm.setProjectFingerprint('proj-hash');
sm.setTrackGuids(['{guid1}']);
sm.save();

const sm2 = new SceneModel(file);
check('object persisted', !!sm2.data.objects['{guid1}']);
check('3 segments persisted', sm2.getSegments('{guid1}').length === 3);

const rDynamic = sm2.resolve('{guid1}', 5);
const rTracked = sm2.resolve('{guid1}', 15);
const rFixed = sm2.resolve('{guid1}', 22);
check('dynamic at t=5', rDynamic.status === 'dynamic');
check('tracked at t=15', rTracked.status === 'tracked-single' && Math.abs(rTracked.offset.z - 0.7) < 1e-6);
check('fixed at t=22 (world path)', rFixed.status === 'fixed' && rFixed.world.length === 2);

check('offset sanitized', (() => { sm2.updateSegmentOffset('{guid1}', 15, { x: 5, y: -1, z: 0.5 }); const o = sm2.resolve('{guid1}', 15).offset; return o.x === 1 && o.y === 0; })());

check('fingerprint persisted', sm2.getFingerprint('{guid1}') === 'abc123');
check('project fingerprint persisted', sm2.data.project.fingerprint === 'proj-hash');
check('invalid status rejected', (() => { sm2.setSegments('{guid1}', [{ t: 0, status: 'bogus' }]); return sm2.resolve('{guid1}', 0).status === 'dynamic'; })());

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
