'use strict';

// One-shot probe: connect to the relay, print the snapshot + a few updates, then exit.
//   node tools/ws-probe.js [--port 8001] [--count 5]
const { WebSocket } = require('ws');

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
}
const PORT = arg('--port', '8001');
const COUNT = parseInt(arg('--count', '5'), 10);

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
let updates = 0;

ws.on('open', () => console.log('connected'));
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'snapshot') {
    console.log('SNAPSHOT', JSON.stringify(m, null, 2));
  } else if (m.type === 'update' && updates < COUNT) {
    updates++;
    console.log('UPDATE', JSON.stringify(m));
    if (updates >= COUNT) {
      console.log('ok — received', updates, 'updates');
      ws.close();
      process.exit(0);
    }
  } else if (m.type === 'bridge') {
    console.log('BRIDGE', JSON.stringify(m));
  }
});
setTimeout(() => { console.error('timeout waiting for updates'); process.exit(1); }, 8000);
