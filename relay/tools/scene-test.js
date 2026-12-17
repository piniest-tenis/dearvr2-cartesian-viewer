'use strict';

// Scene model round-trip test.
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
sm.ensureObject('{guid1}', 'Fipa');
sm.setObjectMode('{guid1}', 'tracked-single');
sm.setObjectOffset('{guid1}', { x: 0.5, y: 0.5, z: 0.7 });
sm.setObjectWorld('{guid1}', [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }, { t: 1, x: 0.6, y: 0.5, z: 0.5 }]);
sm.setFingerprint('{guid1}', 'abc123');
sm.setProjectFingerprint('proj-hash');
sm.setTrackGuids(['{guid1}']);
sm.save();

const sm2 = new SceneModel(file);
check('object persisted', !!sm2.data.objects['{guid1}']);
check('mode persisted', sm2.getObjectMode('{guid1}') === 'tracked-single');
check('offset persisted', Math.abs(sm2.getObjectOffset('{guid1}').z - 0.7) < 1e-6);
check('world persisted (2 keyframes)', sm2.getObjectWorld('{guid1}').length === 2);
check('fingerprint persisted', sm2.getFingerprint('{guid1}') === 'abc123');
check('project fingerprint persisted', sm2.data.project.fingerprint === 'proj-hash');
check('invalid mode rejected', (() => { try { sm2.setObjectMode('{guid1}', 'bogus'); return false; } catch (e) { return true; } })());
check('offset sanitized to [0,1]', (() => { sm2.setObjectOffset('{guid1}', { x: 5, y: -1, z: 0.5 }); const o = sm2.getObjectOffset('{guid1}'); return o.x === 1 && o.y === 0; })());

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
