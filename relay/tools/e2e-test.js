'use strict';

// End-to-end regression test for the relay's label precedence (override-wins).
// Assumes the relay is running on 127.0.0.1:8000 (OSC) / 8001 (WS).
//   node tools/e2e-test.js
const osc = require('osc');
const { WebSocket } = require('ws');

const OSC_PORT = 8000;
const HTTP_PORT = 8001;
const results = [];

function check(name, cond) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
}

const sender = new osc.UDPPort({
  localAddress: '127.0.0.1', localPort: 0,
  remoteAddress: '127.0.0.1', remotePort: OSC_PORT
});

sender.on('ready', () => {
  sender.send({ address: '/objmap/{test1}', args: [{ type: 's', value: 'Test Label' }, { type: 'i', value: 0 }] });
  sender.send({
    address: '/obj/{test1}',
    args: [
      { type: 'f', value: 0.1 }, { type: 'f', value: 0.2 }, { type: 'f', value: 0.3 },
      { type: 'i', value: 1 }, { type: 'i', value: 1 }
    ]
  });

  setTimeout(() => {
    const ws = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type !== 'snapshot') return;
      const o = m.objects['{test1}'];
      check('object discovered', !!o);
      check('source label applied', !!(o && o.label === 'Test Label'));

      ws.send(JSON.stringify({ type: 'setOverride', id: '{test1}', label: 'Renamed' }));

      // Simulate a bridge rescan re-sending the source label; override must win.
      setTimeout(() => {
        sender.send({ address: '/objmap/{test1}', args: [{ type: 's', value: 'Test Label' }, { type: 'i', value: 0 }] });
        setTimeout(() => {
          const ws2 = new WebSocket(`ws://127.0.0.1:${HTTP_PORT}/ws`);
          ws2.on('message', (raw2) => {
            const m2 = JSON.parse(raw2.toString());
            if (m2.type !== 'snapshot') return;
            check('override wins over source label', m2.objects['{test1}'].label === 'Renamed');
            const pass = results.every((r) => r.ok);
            console.log(pass ? '\nALL PASS' : '\nSOME FAILED');
            process.exit(pass ? 0 : 1);
          });
        }, 300);
      }, 200);
    });
  }, 300);
});

sender.open();
setTimeout(() => { console.error('timeout'); process.exit(1); }, 8000);
