'use strict';

const fs = require('fs');
const path = require('path');
const log = require('./logger');

const DEFAULTS = {
  overrides: {}, // stableId -> { label, color, hidden }
  axis: { xRight: true, yUp: true, zFront: true, scale: 1.0 }
};

// Per-project JSON config. Persisted only on explicit save (protocol /config/save).
class Config {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
    this.data = { ...DEFAULTS, overrides: {} };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        this.data = {
          ...DEFAULTS,
          ...raw,
          overrides: { ...(raw.overrides || {}) },
          axis: { ...DEFAULTS.axis, ...(raw.axis || {}) }
        };
        log(`config loaded: ${this.filePath} (${Object.keys(this.data.overrides).length} overrides)`);
      } else {
        log(`no config at ${this.filePath}; starting with defaults`);
      }
    } catch (e) {
      log(`config load failed (${e.message}); starting with defaults`);
    }
  }

  getOverride(id) {
    return this.data.overrides[id] || null;
  }

  setOverride(id, patch) {
    this.data.overrides[id] = { ...(this.data.overrides[id] || {}), ...patch };
  }

  axis() {
    return this.data.axis;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2) + '\n');
      log(`config saved: ${this.filePath}`);
      return true;
    } catch (e) {
      log(`config save failed: ${e.message}`);
      return false;
    }
  }
}

module.exports = { Config, DEFAULTS };
