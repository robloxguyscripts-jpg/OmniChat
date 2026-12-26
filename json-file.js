'use strict';

// Small settings files of the main process, read and written so that nothing
// is lost: an unreadable one is set aside, and a new one replaces the old only
// once it is complete.
const fs = require('node:fs');

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {}; // first run
    console.warn(`Could not read ${file}:`, error.message);
    try {
      fs.renameSync(file, `${file}.corrupt`);
    } catch { /* it cannot be moved either */ }
    return {};
  }
}

function save(file, data) {
  fs.writeFileSync(`${file}.new`, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);
}

module.exports = { load, save };
