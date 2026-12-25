'use strict';

// The web tools' guard: local addresses are never contacted, also by redirect.
// Two servers on this computer stand in for a public site and a private one.
const { app, session } = require('electron');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
const { guard, isPrivate } = require(path.join(root, 'webguard'));

let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};
const serve = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve([server, `http://127.0.0.1:${server.address().port}`]));
});

app.whenReady().then(async () => {
  try {
    const local = ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:c0a8:1'];
    check('private addresses are recognised', local.every(isPrivate) || local.filter((a) => !isPrivate(a)));
    const open = ['1.1.1.1', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111'];
    check('public addresses are not', !open.some(isPrivate) || open.filter(isPrivate));

    let reached = 0;
    const [hidden, secret] = await serve((_q, r) => { reached += 1; r.end('secret'); });
    const [site, address] = await serve((q, r) => {
      if (q.url === '/away') r.writeHead(302, { Location: secret });
      r.end('public page');
    });
    const fetcher = guard(session.fromPartition('guard-test'), (url) => url.startsWith(address));
    const read = (url) => fetcher(url).then((r) => r.text(), (error) => `blocked: ${error.message}`);
    check('an allowed page loads', await read(address) === 'public page' || await read(address));
    check('a local address is blocked', /^blocked/.test(await read(secret)) || 'loaded');
    check('a redirect to a local address is blocked', /^blocked/.test(await read(`${address}/away`)) || 'loaded');
    check('a name pointing at this computer is blocked', /^blocked/.test(await read(secret.replace('127.0.0.1', 'localhost'))) || 'loaded');
    check('the private server was never contacted', reached === 0 || reached);
    hidden.close();
    site.close();
  } catch (error) {
    check(error.message, false);
  }
  app.exit(failed ? 1 : 0);
});
