// API keys go only to their own provider: npm test
const { app } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createKeys } = require('../keys');

let failed = 0;
const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));

app.whenReady().then(() => {
  try {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'omni-keys-')), 'keys.json');
    const keys = createKeys({ file, seal: (k) => `s${k}`, open: (k) => k.slice(1) });
    const stand = keys.set('anthropicKey', 'secret');
    check('the Claude key goes to Anthropic and nowhere else', stand === 'omni-key:anthropicKey' && keys.headers('https://api.anthropic.com/v1/messages', { 'x-api-key': stand })['x-api-key'] === 'secret'
      && !('x-api-key' in keys.headers('https://api.openai.com/v1/responses', { 'x-api-key': stand })));
    const opened = keys.readable('https://api.openai.com/v1/responses', { 'Content-Type': ['a'], 'access-control-allow-origin': ['x'] }, 'http://app');
    check('only key providers\' answers are made readable', opened['Access-Control-Allow-Origin'][0] === 'http://app' && !opened['access-control-allow-origin'] && opened['Content-Type'][0] === 'a'
      && !keys.readable('https://example.com/', { a: ['b'] }, 'http://app')['Access-Control-Allow-Origin']);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  } catch (error) {
    check(error.stack, false);
  }
  app.exit(failed ? 1 : 0);
});
