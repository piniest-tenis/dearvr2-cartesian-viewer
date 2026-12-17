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
const TMP = FILE + '.tmp';

const ids = ['{Syd-guid-0001}', '{Doug-guid-0002}', '{Voice-guid-0003}'];
const labels = { '{Syd-guid-0001}': 'Syd', '{Doug-guid-0002}': 'Doug', '{Voice-guid-0003}': 'Voice' };
let seq = 0;

fs.mkdirSync(path.dirname(FILE), { recursive: true });

function write() {
  const t = Date.now() / 1000;
  const objects = ids.map((id, i) => ({
    id,
    label: labels[id],
    mode: 0,
    x: round(0.5 + 0.35 * Math.sin(t * (0.6 + 0.2 * i) + i)),
    y: round(0.5 + 0.25 * Math.sin(t * 0.4 + i * 2)),
    z: round(0.5 + 0.35 * Math.cos(t * (0.5 + 0.15 * i) + i)),
    seq: seq++,
    alive: 1
  }));
  const data = { version: '0.1.0', transport: 1, objects };
  fs.writeFileSync(TMP, JSON.stringify(data));
  try { fs.unlinkSync(FILE); } catch (e) {}
  fs.renameSync(TMP, FILE);
}

function round(n) { return Math.round(n * 1e6) / 1e6; }

console.log(`mock file writer -> ${FILE}`);
write();
setInterval(write, 50); // 20 Hz
