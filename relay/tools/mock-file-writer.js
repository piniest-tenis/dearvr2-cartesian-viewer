'use strict';

// Mock bridge file writer — drives the relay's file source without Reaper, for dev/testing.
//   node tools/mock-file-writer.js [--file <path>]
const fs = require('fs');
const os = require('os');
const path = require('path');

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
}
const FILE = arg('--file', path.join(os.tmpdir(), 'dearvr-monitor', 'state.json'));

const ids = ['{Syd-guid-0001}', '{Doug-guid-0002}', '{Voice-guid-0003}'];
const labels = { '{Syd-guid-0001}': 'Syd', '{Doug-guid-0002}': 'Doug', '{Voice-guid-0003}': 'Voice' };
let seq = 0;
let ph = 0;

fs.mkdirSync(path.dirname(FILE), { recursive: true });

function write() {
  ph += 0.05; // advancing playhead (seconds), mimicking playback
  const t = Date.now() / 1000;
  const objects = ids.map((id, i) => ({
    id,
    label: labels[id],
    mode: 0,
    x: round(0.5 + 0.35 * Math.sin(t * (0.6 + 0.2 * i) + i)),
    y: round(0.5 + 0.25 * Math.sin(t * 0.4 + i * 2)),
    z: round(0.5 + 0.35 * Math.cos(t * (0.5 + 0.15 * i) + i)),
    width: round(0.15 + 0.4 * (0.5 + 0.5 * Math.sin(t * 0.3 + i))),
    seq: seq++,
    alive: 1
  }));
  const data = {
    version: '0.1.0',
    transport: 1,
    playhead: Math.round(ph * 100) / 100,
    objects,
    listener: { id: '{Listener-guid}', label: 'Listener', x: 0.5, y: 0.5, z: 0.5 }
  };
  fs.writeFileSync(FILE, JSON.stringify(data));
}

function round(n) { return Math.round(n * 1e6) / 1e6; }

console.log(`mock file writer -> ${FILE}`);
write();
setInterval(write, 50); // 20 Hz
