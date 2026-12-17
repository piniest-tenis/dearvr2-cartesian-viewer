'use strict';

// Generates a test "bake" command from the live state file, so the Lua
// write-back can be exercised end-to-end without the full commit UX (#19).
//   node tools/mock-bake.js   (then run bridge/dearvr-writeback.lua in Reaper)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { CommandChannel } = require('../src/command-channel');

const statePath = path.join(os.tmpdir(), 'dearvr-monitor', 'state.json');
const commandPath = path.join(os.tmpdir(), 'dearvr-monitor', 'command.json');

let state;
try {
  state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
} catch (e) {
  console.error(`no state file at ${statePath} — run the bridge in Reaper first`);
  process.exit(1);
}

const objects = {};
for (const o of state.objects || []) {
  if (!o.id) continue;
  const points = [];
  for (let t = 0; t <= 2; t += 0.5) {
    points.push({ t, x: o.x + 0.05 * Math.sin(t), y: o.y, z: o.z + 0.05 * Math.cos(t) });
  }
  objects[o.id] = points;
}

const ch = new CommandChannel(commandPath);
ch.send('bake', { objects });
console.log(`wrote bake command for ${Object.keys(objects).length} object(s) -> ${commandPath}`);
