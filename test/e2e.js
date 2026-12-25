// End-to-end checks with a stubbed model, in a hidden window: npm test
const { app, BrowserWindow, globalShortcut } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
// ROOT points at a packaged app.asar; by default the source tree is tested.
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-e2e-'));
let failed = 0;
fs.rmSync(path.join(T, 'ud'), { recursive: true, force: true });
app.setPath('userData', path.join(T, 'ud'));
BrowserWindow.prototype.show = function () {};
const errors = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') errors.push(e.message.slice(0, 200)); });
  wc.once('did-finish-load', () => fixtures().then(() => run(win)).catch((e) => { failed += 1; console.log('HARNESS FAIL', e.message); }).finally(() => { console.log('CONSOLE', JSON.stringify(errors, null, 1)); app.exit(failed ? 1 : 0); }));
});
async function run(win) {
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(`(async()=>{const $=(s)=>document.querySelector(s);const $$=(s)=>[...document.querySelectorAll(s)];const wait=(ms)=>new Promise(r=>setTimeout(r,ms));${code}})()`, true);
  const shot = async (name) => { await wait(900); if (!process.env.SHOTS) return; fs.mkdirSync(process.env.SHOTS, { recursive: true }); await wc.capturePage(); await wait(300); fs.writeFileSync(path.join(process.env.SHOTS, name + '.png'), (await wc.capturePage()).toPNG()); };
  const check = (name, value) => (value === true || (failed += 1), console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value)));
  wc.debugger.attach();
  const setFiles = async (selector, files) => {
    const { root: doc } = await wc.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', { nodeId: doc.nodeId, selector });
    await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files });
  };
  const stub = `window.puter={ai:{chat:async(m,o)=>{window.sent=m;if(o.model.includes('sonnet')&&m.at(-1).content.includes('FAILME'))throw new Error('no credit');return (async function*(){yield{text:'Answer from '+o.model+' about pineapple.'}})()}},auth:{isSignedIn:()=>true,getMonthlyUsage:async()=>({allowanceInfo:{remaining:12345678,monthUsageAllowance:50000000}})}};
    const real=window.realFetch||=window.fetch; window.fetch=(u,o)=>String(u).includes('api.github.com')?Promise.resolve(new Response(JSON.stringify({tag_name:'v99.0.0',html_url:'https://github.com/robloxguyscripts-jpg/OmniChat/releases'}))):real(u,o);`;
  await wait(2500);
  await js(stub);
  const send = (text) => js(`$('#input').value=${JSON.stringify(text)};$('#input').dispatchEvent(new Event('input'));$('#sendBtn').click();await wait(1500);`);

  await send('hello FAILME');
  check('fallback offered', await js(`return $('.fallback')?.textContent.includes('haiku') || $('.thread').innerText`));
  await js(`$('.fallback').click();await wait(3000);`);
  check('fallback resends', await js(`return $('.message.assistant').innerText.includes('claude-haiku-5-5') || $('.message.assistant').innerText`));
  check('cost estimate', await js(`return !!$('.cost') || 'none'`));
  check('no credit meter', await js(`return !$('#creditChip') && !document.body.textContent.includes('credit left')`));
  await js(`$('[data-action="retry-with"]').click();await wait(300);`);
  await shot('retry');
  await js(`$$('#paletteList .menu-item').find(b=>b.innerText.includes('gemini-3.8-flash')).click();await wait(2000);`);
  check('retry with model', await js(`return $('.message.assistant').innerText.includes('gemini-3.8-flash') && $$('.message.assistant').length===1 || $('.thread').innerText`));
  await shot('chat');

  await js(`$('#input').focus();$('#input').value='/rev';$('#input').dispatchEvent(new Event('input'));`);
  await shot('slash');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  check('slash insert without send', await js(`await wait(500);return $('#input').value.startsWith('Review this code') && $$('.message.user').length===1 || [$('#input').value,$$('.message.user').length]`));
  await js(`$('#input').value='';$('#input').dispatchEvent(new Event('input'));`);

  await js(`$('#toolBtn').click();await wait(300);const f=$('#promptForm');f.elements.title.value='mine';f.elements.text.value='My <b>prompt</b>';f.requestSubmit();`);
  check('save prompt', await js(`return $('#toolBody').textContent.includes('My <b>prompt</b>') || $('#toolBody').textContent`));
  await shot('tool-prompts');
  for (const t of ['backup', 'app']) { await js(`$('[data-tool="${t}"]').click();`); await shot('tool-' + t); }
  check('tab pill', await js(`return $('#toolTabs .thumb').offsetWidth>20 || 'no pill'`));
  await js(`$('#updateCheck').click();await wait(800);`);
  check('update banner', await js(`return $('#updateBanner').classList.contains('show') && $('#updateBanner span').textContent.includes('v99.0.0') || $('#updateBanner').outerHTML`));
  await shot('update');
  check('hotkey registered', globalShortcut.isRegistered({ darwin: 'Command+Space', linux: 'Super+Space' }[process.platform] || 'Alt+Space')
      || globalShortcut.isRegistered('CommandOrControl+Shift+Space'));
  await js(`$('#updateBanner button').click();$('#toolBtn').click();await wait(300);$('[data-tool="app"]').click();if (window.omni.platform !== 'linux') $('[data-pref="keepInTray"]').click();await wait(300);$('#toolClose').click();`);

  // Voice: a tone stands in for speech, then a silent microphone.
  await js(`window.puter.ai.speech2txt=async()=>({text:'spoken words'});
    window.fakeMic=(volume)=>{navigator.mediaDevices.getUserMedia=async()=>{const c=new AudioContext();await c.resume();const o=c.createOscillator(),g=c.createGain(),out=c.createMediaStreamDestination();g.gain.value=volume;o.connect(g).connect(out);o.start();return out.stream;};};`);
  const speak = (volume) => js(`window.fakeMic(${volume});$('#input').value='';$('#micBtn').click();await wait(700);$('#micBtn').click();await wait(900);return [$('#input').value,$('.toast')?.textContent]`);
  const heard = await speak(0.8);
  check('voice to text', heard[0].includes('spoken words') || heard);
  const silent = await speak(0);
  check('silent microphone named', (silent[0] === '' && /No sound from/.test(silent[1])) || silent);
  await js(`$('#input').value='';$('#input').dispatchEvent(new Event('input'));$('#toolBtn').click();await wait(200);$('[data-tool="app"]').click();await wait(400);`);
  check('microphone picker', await js(`return !!$('[data-mic] option') || $('#toolBody').textContent`));
  await js(`$('#toolClose').click();`);

  await js(`$('#arenaBtn').click();`);
  await send('compare these');
  await js(`$('[data-action="vote"]').click();await wait(300);`);
  check('vote', await js(`return $('.vote.won')?.textContent.includes('Preferred') || $('.thread').innerText`));
  await shot('arena');
  await js(`$('#toolBtn').click();await wait(200);$('[data-tool="ranking"]').click();`);
  check('ranking', await js(`return $$('.rank').length===2 && $('.rank').textContent.includes('100%') || $('#toolBody').textContent`));
  await shot('tool-ranking');
  await js(`$('#toolClose').click();$('#arenaBtn').click();`);

  await js(`$('#newChatBtn').click();`);
  await setFiles('#fileInput', [path.join(T, 't.pdf'), path.join(T, 't.docx')]);
  check('pdf and docx chips', await js(`await wait(2500);return $('#attachments').children.length===2 || $('#toast').textContent`));
  await send('read them');
  check('pdf and docx text sent', await js(`const s=JSON.stringify(window.sent);return s.includes('PDF says kiwi')&&s.includes('Word says mango') || s`));

  await js(`$('#newChatBtn').click();`);
  await setFiles('#folderInput', [path.join(T, 'folder', 'demo')]);
  check('folder chip', await js(`await wait(1200);return $('#folderChip span').textContent.startsWith('demo: 2 files') || [$('#folderChip').outerHTML,$('#toast').textContent]`));
  await send('what is the secret word');
  check('folder sent, secrets skipped', await js(`const s=JSON.stringify(window.sent);return s.includes('banana')&&!s.includes('KEY=abc') || s`));
  await shot('folder');

  await js(`$('#searchInput').value='kiwi';$('#searchInput').dispatchEvent(new Event('input'));`);
  await js(`$('#searchInput').value='pineapple';$('#searchInput').dispatchEvent(new Event('input'));await wait(100);$('.chat-row').click();`);
  check('search snippet and jump', await js(`return !!$('.chat-title mark') && !!$('.message.found') || $('#chatList').innerHTML`));
  await shot('search');
  await js(`$('#searchInput').value='';$('#searchInput').dispatchEvent(new Event('input'));`);

  const backup = { app: 'OmniChat', format: 1, chats: [{ id: 'restored1', title: 'From backup', messages: [{ id: 'm1', role: 'user', content: 'hi', images: ['javascript:x'] }] }, { id: '"><img src=x>', messages: [] }], prefs: { accent: 'emerald', prompts: [{ id: 'p9', title: 'imported', text: 'x' }] } };
  fs.writeFileSync(path.join(T, 'backup.json'), JSON.stringify(backup));
  const before = await js(`return JSON.parse(localStorage.getItem('omnichat.chats')).length`);
  await js(`$('#toolBtn').click();await wait(200);$('[data-tool="backup"]').click();`);
  await setFiles('#backupFile', [path.join(T, 'backup.json')]);
  await wait(3000);
  check('restore merges', await js(`const c=JSON.parse(localStorage.getItem('omnichat.chats')),p=JSON.parse(localStorage.getItem('omnichat.prefs'));return c.length===${before}+1 && p.accent==='emerald' && p.prompts.some(x=>x.id==='p9') && p.prompts.some(x=>x.title==='mine') && document.body.innerText.includes('From backup') || [c.length,${before},p.accent]`));
  await js(stub);
  await js(`$('#toolBtn').click();await wait(300);$('[data-tool="app"]').click();await wait(600);`); await shot('em-toolbox'); await js(`$('#toolClose').click();$('#settingsBtn').click();`); await shot('settings');
  await js(`$('#settingsClose').click();$('#drawerBtn').click();`); await shot('drawer');
  if (process.platform !== 'linux') {
    win.close();
    await wait(800);
    check('close keeps running in tray', !win.isDestroyed() && !win.isVisible());
  }
}
async function fixtures() {
  const folder = path.join(T, 'folder', 'demo');
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'README.md'), '# Demo\nsecret word is banana\n');
  fs.writeFileSync(path.join(folder, 'sub', 'a.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(folder, '.env'), 'KEY=abc\n');
  fs.writeFileSync(path.join(folder, 'node_modules', 'i.js'), 'x\n');

  const JSZip = require(path.join(__dirname, '..', 'node_modules', 'jszip'));
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Word says mango</w:t></w:r></w:p></w:body></w:document>');
  fs.writeFileSync(path.join(T, 't.docx'), await zip.generateAsync({ type: 'nodebuffer' }));

  const content = 'BT /F1 12 Tf 20 200 Td (PDF says kiwi) Tj ET';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', '<</Length ' + content.length + '>>stream\n' + content + '\nendstream', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n';
    return at;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n' + xref + '\n%%EOF';
  fs.writeFileSync(path.join(T, 't.pdf'), pdf);
}
setTimeout(() => { console.log('HARNESS FAIL timed out'); app.exit(1); }, 180000);
require(path.join(root, 'main.js'));
