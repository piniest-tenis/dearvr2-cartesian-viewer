#!/usr/bin/env node
'use strict';

// One-command launcher: starts the relay (if not already running) and opens the viewer.
//   node launch.js          (or double-click launch.bat on Windows)
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 8001;

function portInUse() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(true));
    server.once('listening', () => server.close(() => resolve(false)));
    server.listen(PORT, HOST);
  });
}

function openBrowser() {
  const url = `http://${HOST}:${PORT}/`;
  const p = process.platform;
  let child;
  if (p === 'win32') child = spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
  else if (p === 'darwin') child = spawn('open', [url], { stdio: 'ignore' });
  else child = spawn('xdg-open', [url], { stdio: 'ignore' });
  if (child) child.on('error', () => {});
}

(async () => {
  if (await portInUse()) {
    console.log(`relay already running on ${HOST}:${PORT} — opening viewer`);
    openBrowser();
    return;
  }

  const relayDir = path.join(__dirname, 'relay');
  console.log('starting relay… (Ctrl+C to stop)');
  const relay = spawn(process.execPath, [path.join(relayDir, 'src', 'index.js')], {
    cwd: relayDir,
    stdio: 'inherit'
  });
  relay.on('error', (err) => { console.error('failed to start relay:', err.message); process.exit(1); });
  relay.on('exit', (code) => process.exit(code == null ? 0 : code));

  setTimeout(openBrowser, 1200);
})();
