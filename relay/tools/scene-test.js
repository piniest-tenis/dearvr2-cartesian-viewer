'use strict';

// Scene model round-trip test (single per-object status).
const fs = require('fs');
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
sm.setStatus('{guid1}', 'fixed');
sm.setOffset('{guid1}', { x: 0.5, y: 0.5, z: 0.7 });
sm.setFingerprint('{guid1}', 'abc123');
sm.setProjectFingerprint('proj-hash');
sm.setTrackGuids(['{guid1}']);
sm.save();

const sm2 = new SceneModel(file);
check('object persisted', !!sm2.data.objects['{guid1}']);
const r = sm2.resolve('{guid1}');
check('status persisted (fixed)', r.status === 'fixed');
check('offset persisted (z=0.7)', Math.abs(r.offset.z - 0.7) < 1e-6);

check('offset sanitized', (() => { sm2.setOffset('{guid1}', { x: 5, y: -1, z: 0.5 }); const o = sm2.resolve('{guid1}').offset; return o.x === 1 && o.y === 0; })());

check('fingerprint persisted', sm2.getFingerprint('{guid1}') === 'abc123');
check('project fingerprint persisted', sm2.data.project.fingerprint === 'proj-hash');
check('invalid status rejected', (() => { sm2.setStatus('{guid1}', 'bogus'); return sm2.resolve('{guid1}').status === 'dynamic'; })());

// Migration: an old timeline-shaped object collapses to its last segment.
const migFile = file + '.mig';
fs.writeFileSync(migFile, JSON.stringify({
  version: 4,
  objects: {
    '{old}': { label: 'x', segments: [{ t: 0, status: 'dynamic' }, { t: 10, status: 'fixed' }] },
    '{old2}': { label: 'y', mode: 'tracked-single', offset: { x: 0.5, y: 0.5, z: 0.3 } }
  }
}));
const sm4 = new SceneModel(migFile);
check('timeline migrates to last status (fixed)', sm4.resolve('{old}').status === 'fixed');
check('legacy v2 migrates (tracked-single)', sm4.resolve('{old2}').status === 'tracked-single');
try { fs.unlinkSync(migFile); } catch (e) {}

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
