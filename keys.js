'use strict';

// API keys live here, in the main process. The page only ever holds a stand-in
// ("omni-key:geminiKey"); the real key is put into a request as it leaves, and
// only when it is going to that key's own provider.
const fs = require('node:fs');
const vault = require('./vault');

const STAND_IN = 'omni-key:';
const HOSTS = {
  anthropicKey: 'https://api.anthropic.com',
  openaiKey: 'https://api.openai.com',
  geminiKey: 'https://generativelanguage.googleapis.com',
  openrouterKey: 'https://openrouter.ai',
  groqKey: 'https://api.groq.com'
};
const NAMES = [...Object.keys(HOSTS), 'customKey'];

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

function createKeys({ file, seal = vault.seal, open = vault.open }) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { /* none yet */ }

  function write() {
    fs.writeFileSync(`${file}.new`, JSON.stringify(saved), { mode: 0o600 });
    fs.renameSync(`${file}.new`, file);
  }

  // Without a system keyring the key is kept as it is, readable by this user only.
  function put(name, key, base) {
    const sealed = seal(key);
    const origin = name === 'customKey' ? originOf(base) : HOSTS[name];
    saved[name] = sealed ? { sealed, origin } : { plain: key, origin };
    write();
  }

  // Keys kept as they were for want of a keyring are encrypted once there is one.
  for (const entry of Object.values(saved)) {
    const sealed = typeof entry.plain === 'string' && seal(entry.plain);
    if (!sealed) continue;
    entry.sealed = sealed;
    delete entry.plain;
    write();
  }

  // Decrypted only when needed and not kept, so it stays in memory briefly.
  const read = (name) => {
    const entry = saved[name];
    return entry ? entry.plain ?? open(entry.sealed) : null;
  };

  // Takes what the page was given or found on disk, and answers with what the
  // page may keep: a stand-in, '' for no key, or the value itself when it is an
  // older encrypted key this computer cannot open yet.
  function set(name, value, base = '') {
    if (!NAMES.includes(name)) return '';
    const text = String(value || '');
    if (!text) {
      if (saved[name]) {
        delete saved[name];
        write();
      }
      return '';
    }
    if (text === STAND_IN + name) {
      const entry = saved[name];
      if (!entry) return '';
      // A key is never carried over to another address.
      if (name === 'customKey' && originOf(base) !== entry.origin) {
        delete saved[name];
        write();
        return '';
      }
      return text;
    }
    if (text.startsWith(STAND_IN)) return '';
    // 2.0.3 and earlier kept the encrypted key in the page's storage.
    if (text.startsWith(vault.PREFIX)) {
      const key = open(text);
      if (typeof key !== 'string') return text;
      put(name, key, base);
    } else {
      put(name, text, base);
    }
    return STAND_IN + name;
  }

  // Swaps stand-ins in a request's headers for the keys. One sent to any other
  // address is removed.
  function headers(url, sent) {
    const out = { ...sent };
    for (const [header, value] of Object.entries(out)) {
      const found = /^(Bearer )?omni-key:(\w+)$/.exec(String(value));
      if (!found) continue;
      const [, bearer = '', name] = found;
      const key = saved[name]?.origin === originOf(url) ? read(name) : null;
      if (typeof key === 'string') out[header] = bearer + key;
      else delete out[header];
    }
    return out;
  }

  // Some providers let a page read their answers but not their errors or limits.
  // Only for the key providers' own addresses.
  function readable(url, received, page) {
    if (!Object.values(HOSTS).includes(originOf(url))) return received;
    const kept = Object.entries(received || {}).filter(([header]) => !/^access-control-(allow-origin|expose-headers)$/i.test(header));
    return { ...Object.fromEntries(kept), 'Access-Control-Allow-Origin': [page], 'Access-Control-Expose-Headers': ['*'] };
  }

  const all = () => Object.fromEntries(NAMES.map((name) => [name, read(name)]).filter(([, key]) => typeof key === 'string'));

  return { set, headers, readable, all };
}

module.exports = { createKeys, STAND_IN };
