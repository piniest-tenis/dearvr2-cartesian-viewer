'use strict';

// Apply flow test: setListener -> apply -> command file written.
const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');

const commandPath = path.join(process.cwd(), '_tcommand.json');
const ws = new WebSocket('ws://127.0.0.1:8001/ws');
let sent = false;

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'snapshot' && !sent) {
    sent = true;
    const ids = Object.keys(m.objects || {});
    if (!ids.length) { console.log('FAIL - no objects'); process.exit(1); }
    ws.send(JSON.stringify({ type: 'setListener', mode: 'single', anchor: ids[0], offset: { x: 0.5, y: 0.5, z: 0.5 } }));
    ws.send(JSON.stringify({ type: 'apply' }));
  } else if (m.type === 'bake-status') {
    console.log('bake-status:', JSON.stringify(m));
    const cmd = JSON.parse(fs.readFileSync(commandPath, 'utf8'));
    console.log('command type:', cmd.type, '| objects:', Object.keys(cmd.payload.objects || {}).length);
    const points = Object.values(cmd.payload.objects || {})[0];
    console.log('first object points:', JSON.stringify(points));
    const ok = cmd.type === 'bake' && Object.keys(cmd.payload.objects || {}).length > 0 && m.objectCount > 0;
    console.log(ok ? 'PASS' : 'FAIL');
    ws.close();
    process.exit(ok ? 0 : 1);
  }
});

setTimeout(() => { console.error('timeout'); process.exit(1); }, 8000);
