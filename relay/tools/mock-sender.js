'use strict';

// Mock OSC sender — drives the relay without Reaper, for development/testing.
//   node tools/mock-sender.js [--osc-port 8000]
const osc = require('osc');

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
}
const REMOTE_PORT = parseInt(arg('--osc-port', '8000'), 10);

const port = new osc.UDPPort({
  localAddress: '127.0.0.1',
  localPort: 0,
  remoteAddress: '127.0.0.1',
  remotePort: REMOTE_PORT
});

const ids = ['{Syd-guid-0001}', '{Doug-guid-0002}', '{Voice-guid-0003}'];
let seq = 0;

port.on('ready', () => {
  console.log(`mock sender -> udp://127.0.0.1:${REMOTE_PORT}`);
  port.send({ address: '/bridge/version', args: [{ type: 's', value: '0.1.0' }] });

  setInterval(() => {
    port.send({ address: '/bridge/heartbeat', args: [{ type: 'f', value: Date.now() / 1000 }] });
    port.send({ address: '/bridge/transport', args: [{ type: 'i', value: 1 }] });

    const t = Date.now() / 1000;
    ids.forEach((id, i) => {
      const x = 0.5 + 0.35 * Math.sin(t * (0.6 + 0.2 * i) + i);
      const y = 0.5 + 0.25 * Math.sin(t * 0.4 + i * 2);
      const z = 0.5 + 0.35 * Math.cos(t * (0.5 + 0.15 * i) + i);
      port.send({
        address: `/obj/${id}`,
        args: [
          { type: 'f', value: x },
          { type: 'f', value: y },
          { type: 'f', value: z },
          { type: 'i', value: seq++ },
          { type: 'i', value: 1 }
        ]
      });
    });
  }, 50);
});

port.open();
