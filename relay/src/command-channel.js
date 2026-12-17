'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

// ---------------------------------------------------------------------------
// Relay -> bridge command channel (spec §6, D21).
//
// A single JSON file the relay writes atomically (tmp + rename) and the Lua
// bridge polls. Each command carries a monotonic `commandId` so the bridge can
// ignore replayed/out-of-order commands (id <= last processed).
//
// File shape: { "commandId": N, "type": "...", "payload": {...}, "ts": ms }
class CommandChannel {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.nextId = 1;
  }

  send(type, payload) {
    const cmd = { commandId: this.nextId++, type, payload: payload || {}, ts: Date.now() };
    const tmp = this.filePath + '.tmp';
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(cmd));
    try { fs.unlinkSync(this.filePath); } catch (e) { /* first write */ }
    fs.renameSync(tmp, this.filePath);
    log(`command #${cmd.commandId} ${type}`);
    return cmd;
  }

  path() { return this.filePath; }
}

module.exports = { CommandChannel };
