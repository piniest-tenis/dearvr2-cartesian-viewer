'use strict';

// Native always-on-top window wrapping the existing three.js viewer.
// On launch it starts the relay (if not already running) and loads the viewer.
//   cd native && npm install && npm start

const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 8001;
const URL = `http://${HOST}:${PORT}/`;

let relayChild = null;

function portInUse() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(true));
    server.once('listening', () => server.close(() => resolve(false)));
    server.listen(PORT, HOST);
  });
}

function startRelay() {
  // Run the relay with the Electron binary in Node mode (ELECTRON_RUN_AS_NODE),
  // so we don't depend on `node` being on PATH.
  const relayScript = path.join(__dirname, '..', 'relay', 'src', 'index.js');
  relayChild = spawn(process.execPath, [relayScript], {
    cwd: path.join(__dirname, '..', 'relay'),
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  });
  relayChild.on('error', () => { relayChild = null; });
  relayChild.on('exit', () => { relayChild = null; });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 480,
    minHeight: 360,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    backgroundColor: '#10141a',
    title: 'dearVR Object Monitor',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadURL(URL);
}

app.whenReady().then(async () => {
  if (!(await portInUse())) {
    startRelay();
    await new Promise((resolve) => setTimeout(resolve, 800)); // let the relay boot
  }
  createWindow();
});

app.on('window-all-closed', () => {
  if (relayChild) {
    try { relayChild.kill(); } catch (e) {}
    relayChild = null;
  }
  app.quit();
});
