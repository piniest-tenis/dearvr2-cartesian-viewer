'use strict';

// Preview flow test: connect, set listener (single, first anchor), verify preview.
const { WebSocket } = require('ws');

const ws = new WebSocket('ws://127.0.0.1:8001/ws');
let sent = false;

ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === 'snapshot' && !sent) {
    sent = true;
    const ids = Object.keys(m.objects || {});
    console.log(`snapshot objects: ${ids.length}`);
    if (ids.length) {
      ws.send(JSON.stringify({ type: 'setListener', mode: 'single', anchor: ids[0], offset: { x: 0.5, y: 0.5, z: 0.5 } }));
    } else {
      console.log('FAIL - no objects');
      process.exit(1);
    }
  } else if (m.type === 'preview') {
    console.log('PREVIEW mode:', m.listener.mode, 'anchor:', m.listener.anchor);
    console.log('PREVIEW anchorPos:', JSON.stringify(m.anchorPos));
    console.log('PREVIEW listenerPos:', JSON.stringify(m.listenerPos));
    console.log('PREVIEW object count:', Object.keys(m.objects || {}).length);
    const ok = m.anchorPos !== null && m.listenerPos !== null && Object.keys(m.objects || {}).length > 0;
    console.log(ok ? 'PASS' : 'FAIL');
    ws.close();
    process.exit(ok ? 0 : 1);
  }
});

setTimeout(() => { console.error('timeout'); process.exit(1); }, 8000);
