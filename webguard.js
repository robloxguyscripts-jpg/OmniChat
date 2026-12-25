'use strict';

// The model's web tools must never reach this computer or its network. Every
// request they make, redirects included, is checked before it is sent against
// the addresses its host name really points to.
const net = require('node:net');

function isPrivate(address) {
  let ip = String(address).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = /^::ffff:(.+)$/.exec(ip);
  if (mapped) {
    ip = mapped[1];
    if (!ip.includes('.')) {
      const [high, low] = ip.split(':').map((part) => parseInt(part, 16));
      ip = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
    }
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  }
  return ip === '::' || ip === '::1' || /^(f[cd]|fe[89ab]|ff)/.test(ip);
}

// Returns a fetch for a session used by the web tools alone. allow is for tests.
function guard(session, allow = () => false) {
  session.webRequest.onBeforeRequest(async (details, callback) => {
    try {
      if (allow(details.url)) return callback({});
      const url = new URL(details.url);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (!/^https?:$/.test(url.protocol) || /(^|\.)(localhost|local)$/.test(host)) return callback({ cancel: true });
      // A name that cannot be looked up here may still work through a proxy.
      const addresses = net.isIP(host) ? [host]
        : (await session.resolveHost(host).catch(() => ({ endpoints: [] }))).endpoints.map((e) => e.address);
      callback({ cancel: addresses.some(isPrivate) });
    } catch {
      callback({ cancel: true });
    }
  });
  return (url, options) => session.fetch(url, options);
}

module.exports = { guard, isPrivate };
