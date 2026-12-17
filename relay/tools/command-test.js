'use strict';

// Command channel test: atomic write + monotonic ids.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CommandChannel } = require('../src/command-channel');

const file = path.join(os.tmpdir(), 'dearvr-monitor', 'command-test.json');

let pass = 0;
let fail = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (cond) pass++; else fail++;
}

const ch = new CommandChannel(file);
ch.send('bake', { objects: { '{guid1}': [{ t: 0, x: 0.5, y: 0.5, z: 0.5 }] } });
ch.send('set-param', { trackMode: 1 });

const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
check('commandId is monotonic (2)', raw.commandId === 2);
check('latest type on disk', raw.type === 'set-param');
check('payload round-trips', raw.payload.trackMode === 1);
check('tmp file cleaned up', !fs.existsSync(file + '.tmp'));

// idempotent monotonic ids across a new channel instance would reset; verify id increments in-session
ch.send('bake', {});
const raw2 = JSON.parse(fs.readFileSync(file, 'utf8'));
check('id increments to 3', raw2.commandId === 3);

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
