'use strict';

// API keys are encrypted with the system's own store: Windows DPAPI, the macOS
// Keychain or the Linux keyring. The secret belongs to the user's profile, not
// to a version of the app, so it still opens after any number of updates.
const { safeStorage } = require('electron');

const PREFIX = 'enc:v1:';

// A Linux desktop without a keyring only offers a fixed password, which would
// look encrypted without being so.
function usable() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

// Both return null when they cannot, and the caller keeps what it had.
function seal(text) {
  try {
    return text && usable() ? PREFIX + safeStorage.encryptString(text).toString('base64') : null;
  } catch {
    return null;
  }
}

function open(value) {
  try {
    return safeStorage.decryptString(Buffer.from(String(value).slice(PREFIX.length), 'base64'));
  } catch {
    return null;
  }
}

// Null when keys can be encrypted here; otherwise how to get a keyring.
function status() {
  return process.platform === 'linux' && !usable() ? require('./keyring').plan(process.env) : null;
}

module.exports = { PREFIX, seal, open, status };
