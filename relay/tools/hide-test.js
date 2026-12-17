'use strict';

// Verify: setOverride(hidden) -> relay broadcasts 'object' and persists to config,
// so a fresh snapshot shows the object hidden.
const { WebSocket } = require('ws');
const HTTP_PORT = 8001;

function snapshotOnce(cb) {
  const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'snapshot') { cb(ws, m); }
  });
}

let sawObjectBroadcast = false;

snapshotOnce((ws, snap) => {
  const ids = Object.keys(snap.objects || {});
  if (!ids.length) { console.log('FAIL - no objects present'); process.exit(1); }
  const target = ids[0];
  console.log(`objects=${ids.length}; hiding "${target}"`);

  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'object' && m.id === target) {
      sawObjectBroadcast = true;
      console.log(`broadcast type=object hidden=${m.hidden}`);
    }
  });

  ws.send(JSON.stringify({ type: 'setOverride', id: target, hidden: true }));
  ws.send(JSON.stringify({ type: 'saveConfig' }));

  setTimeout(() => {
    snapshotOnce((ws2, snap2) => {
      const o = snap2.objects[target];
      const ok = !!(o && o.hidden === true) && sawObjectBroadcast;
      console.log(`snapshot hidden=${o && o.hidden} broadcast=${sawObjectBroadcast}`);
      console.log(ok ? 'PASS' : 'FAIL');
      process.exit(ok ? 0 : 1);
    });
  }, 400);
});

setTimeout(() => { console.error('timeout'); process.exit(1); }, 8000);
