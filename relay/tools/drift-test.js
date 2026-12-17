'use strict';

// Drift detection + re-import flow test: apply (capture), wait for the mock to
// move objects, apply again -> drift, re-import -> re-captured.
const { WebSocket } = require('ws');
const ws = new WebSocket('ws://127.0.0.1:8001/ws');
let applied = false;
let driftSeen = false;

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'snapshot' && !applied) {
    applied = true;
    ws.send(JSON.stringify({ type: 'apply' }));
  } else if (m.type === 'bake-status' && !driftSeen) {
    setTimeout(() => ws.send(JSON.stringify({ type: 'apply' })), 1500);
  } else if (m.type === 'drift') {
    driftSeen = true;
    console.log(`drift on ${m.objects.length} object(s)`);
    ws.send(JSON.stringify({ type: 're-import' }));
  } else if (m.type === 're-imported') {
    console.log(`re-imported ${m.objectCount} object(s)`);
    console.log(driftSeen ? 'PASS' : 'FAIL');
    ws.close();
    process.exit(driftSeen ? 0 : 1);
  }
});

setTimeout(() => { console.error('timeout (no drift seen)'); process.exit(1); }, 12000);
