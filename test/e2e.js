// End-to-end checks with a stubbed model, in a hidden window: npm test
const { app, BrowserWindow, globalShortcut } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
// ROOT points at a packaged app.asar; by default the source tree is tested.
const root = process.env.ROOT ? path.resolve(process.env.ROOT) : path.join(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'omnichat-e2e-'));
let failed = 0;
fs.rmSync(path.join(T, 'ud'), { recursive: true, force: true });
app.setPath('userData', path.join(T, 'ud'));
// Tools work in a throwaway Documents folder; approvals are clicked here.
app.setPath('documents', T);
let approve = true;
const approvals = [];
let main = null;
BrowserWindow.prototype.show = function () {};
let maximized = 0; // asked for, but never shown
BrowserWindow.prototype.maximize = function () { maximized += 1; };
const errors = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  if (main) {
    wc.once('did-finish-load', async () => {
      await wait(1200);
      if (win.isDestroyed() || approve === null) return;
      approvals.push(await wc.executeJavaScript('document.body.innerText'));
      if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'approval.png'), (await wc.capturePage()).toPNG());
      wc.executeJavaScript(`document.getElementById('${approve ? 'allow' : 'deny'}').click()`);
    });
    return;
  }
  main = win;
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
  // Puter's real script is boxed: its own origin, and no way into the app.
  const box = wc.mainFrame.framesInSubtree.find((f) => f.url.endsWith('/puter.html'));
  const inBox = (code) => box.executeJavaScript(`(async()=>{${code}})()`, true);
  for (let i = 0; i < 40 && !await inBox('return !!window.puter?.ai').catch(() => false); i += 1) await wait(500);
  check('the Puter script loads in its own frame', await inBox('return !!window.puter?.ai && location.hostname === "localhost"'));
  check('and not in the app page', await js(`return !document.querySelector('script[src*="puter.com"]')`));
  check('the frame cannot reach the app, its storage or its tools', await inBox('let seen = []; try { seen.push(parent.localStorage.length) } catch {} try { seen.push(parent.document.title) } catch {} return (!seen.length && !window.omni && !localStorage.getItem("omnichat.chats")) || [seen, typeof window.omni]'));
  check('the frame address serves nothing of the app', await inBox('return (await fetch("/")).status === 404 && (await fetch("/src/app.js")).status === 404'));
  // Puter is faked inside the frame, so this goes through the real bridge.
  await inBox(`window.puter.ai.chat = async (messages) => { if (messages[0].content === 'fail') throw { error: { message: 'boxed failure' } }; return (async function* () { yield { text: 'through ' }; yield { text: 'the box' }; })(); };`);
  check('a reply streams through the frame', await js(`let text=''; for await (const part of await window.puter.ai.chat([{role:'user',content:'hi'}],{stream:true})) text+=part.text; return text==='through the box' || text`));
  check('and so does an error', await js(`return window.puter.ai.chat([{role:'user',content:'fail'}],{}).then(()=>'no error',(e)=>e.error?.message==='boxed failure' || JSON.stringify(e))`));
  check('the sign-in cover closes afterwards', await js(`return !$('#puterBox').classList.contains('open')`));
  await js(`$('#input').value='hello box';$('#input').dispatchEvent(new Event('input'));$('#sendBtn').click();await wait(2000);`);
  check('a chat in the app goes through the frame', await js(`return $('.message.assistant')?.innerText.includes('through the box') || $('.thread').innerText`));
  await js(`$('#newChatBtn').click();`);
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
  await js(`$('#updateBanner button').click();$('#toolBtn').click();await wait(300);$('[data-tool="app"]').click();await wait(300);$('#toolClose').click();`);

  // Voice: a tone stands in for speech, then a silent microphone.
  await js(`window.puter.ai.speech2txt=async()=>({text:'spoken words'});
    window.fakeMic=(volume)=>{navigator.mediaDevices.getUserMedia=async()=>{const c=new AudioContext();await c.resume();const o=c.createOscillator(),g=c.createGain(),out=c.createMediaStreamDestination();g.gain.value=volume;o.connect(g).connect(out);o.start();return out.stream;};};`);
  const speak = (volume) => js(`window.fakeMic(${volume});$('#input').value='';$('#micBtn').click();await wait(700);$('#micBtn').click();await wait(900);return [$('#input').value,$('.toast')?.textContent]`);
  let heard = await speak(0.8);
  // A build machine's audio can still be waking up, so silence is tried again.
  for (let i = 0; i < 2 && !heard[0]; i += 1) heard = await speak(0.8);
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
  // Tool use end to end: the model asks, the user allows, the app does it.
  await js(`$('#toolClose').click();$('#drawerClose')?.click();window.puter={ai:{chat:async(m)=>{window.sent=m;const last=m.at(-1).content;const reply=last.startsWith('Result of')?'Done: the note is saved.':'Saving it now. <tool_call>{"name":"write_file","arguments":{"path":"note.txt","content":"written by a tool"}}</tool_call>';return (async function*(){for(const c of reply.match(/.{1,7}/gs))yield{text:c}})()}},auth:{isSignedIn:()=>true}};$('#newChatBtn')?.click();`);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'n',ctrlKey:true,bubbles:true}));await wait(600);`);
  check('rotating greeting', await js(`const a=$('.greeting').innerText;await wait(5200);return $('.greeting').innerText!==a || a`));
  await shot('home');
  check('splash gone', await js(`const s=getComputedStyle($('#splash'));return s.display==='none' || s.visibility==='hidden' || s.opacity`));
  check('the app opens filling the screen', maximized === 1 || maximized);
  check('a fresh start is in chat mode', await js(`return $('[data-appmode="chat"]').classList.contains('active') && $('#filesBtn').hidden`));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'E',ctrlKey:true,shiftKey:true,bubbles:true}));await wait(200);`);
  check('Ctrl+Shift+E switches to code mode, and it is remembered', await js(`return $('[data-appmode="code"]').classList.contains('active') && !$('#filesBtn').hidden && Object.values(localStorage).some((v) => v.includes('"mode":"code"'))`) === true);
  check('tools default to asking', await js(`return $('#agentLabel').textContent==='Tools: Ask first' || $('#agentLabel').textContent`));
  await send('write a note');
  await wait(3500);
  const note = path.join(T, 'OmniChat Workspace', 'note.txt');
  // The Allow window takes longer on some machines, so the reply is waited for.
  await js(`for(let i=0;i<60 && !$$('.message.assistant').at(-1)?.innerText.includes('the note is saved');i+=1) await wait(250);`);
  check('tool writes the file after approval', fs.existsSync(note) && fs.readFileSync(note, 'utf8') === 'written by a tool' || approvals);
  check('approval shows the change', /note\.txt/.test(approvals[0]) && /\+ written by a tool/.test(approvals[0]) || approvals);
  check('tool step and answer shown', await js(`const m=$$('.message.assistant').at(-1);return !!m.querySelector('.tool-step .ph-check') && m.innerText.includes('Done: the note is saved.') && !m.innerText.includes('tool_call') || m.innerText`));
  check('tools are offered to the model', await js(`return window.sent[0].role==='system' && window.sent[0].content.includes('web_search') || window.sent[0].content`));
  await shot('tool-chat');
  fs.rmSync(note, { force: true });
  approve = false;
  await send('write it again');
  await wait(3500);
  check('denied tool does nothing', !fs.existsSync(note) && await js(`return !!$$('.message.assistant').at(-1).querySelector('.tool-step.failed')`) === true);
  // A command request shows how risky it is. The answer is no, so nothing runs.
  fs.writeFileSync(path.join(T, 'OmniChat Workspace', 'old.txt'), 'keep me');
  await js(`window.puter.ai.chat=async(m)=>{const reply=m.at(-1).content.startsWith('Result of')?'Left alone.':'<tool_call>{"name":"run_command","arguments":{"command":"rm old.txt"}}</tool_call>';return (async function*(){yield{text:reply}})()};`);
  await send('delete old.txt');
  await wait(3500);
  check('risk badge on a delete', /High risk/.test(approvals.at(-1)) && /Deletes 1 file/.test(approvals.at(-1)) && /old\.txt\s*7 B/.test(approvals.at(-1)) || approvals.at(-1));
  check('the file is still there', fs.existsSync(path.join(T, 'OmniChat Workspace', 'old.txt')));
  check('typing does not redraw the Send button', await js(`const i=$('#input'),b=$('#sendBtn');i.value='a';i.dispatchEvent(new Event('input',{bubbles:true}));const icon=b.firstElementChild;i.value='ab';i.dispatchEvent(new Event('input',{bubbles:true}));const same=b.firstElementChild===icon;i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));return same`));
  // Run on a code block opens the Canvas, asks, and shows what the program printed.
  approve = true;
  await js(`window.puter.ai.chat=async()=>(async function*(){yield{text:'\`\`\`python\\nprint("ran", 6*7)\\n\`\`\`'}})();`);
  await send('python please');
  await wait(1500);
  // Run makes a script for a terminal and hands it to the system.
  const { shell } = require('electron');
  const openPath = shell.openPath;
  let opened = '';
  shell.openPath = async (file) => { opened = file; return ''; };
  await js(`$$('[data-action="run"]').at(-1).click();`);
  // The first run may still be unpacking Python, which is slow on a build machine.
  // Linux starts its terminal another way, so nothing is ever opened there.
  if (process.platform === 'linux') await wait(4000);
  for (let i = 0; process.platform !== 'linux' && !opened && i < 120; i += 1) await wait(500);
  await wait(500);
  if (process.platform === 'win32' && fs.existsSync(opened)) check('the script names the program by its full path', /^"[A-Za-z]:\\[^"]+\.exe"/m.test(fs.readFileSync(opened, 'utf8')) || fs.readFileSync(opened, 'utf8'));
  check('Run opens a window with no question first', (process.platform === 'linux' || (fs.existsSync(opened) && fs.readFileSync(opened, 'utf8').includes('main.py'))) && await js(`return !$('#runOverlay')`) === true || opened);
  shell.openPath = openPath;
  // The Canvas still shows the raw output.
  await js(`$$('[data-action="canvas"]').at(-1).click();await wait(500);$('#canvasStage [data-run]').click();`);
  const outcome = () => js(`return $('#canvasStage .run-out')?.textContent||''`);
  for (let i = 0; i < 30 && !/ran 42|not installed/.test(await outcome()); i += 1) await wait(1000);
  check('Run shows the output, or offers the download', /ran 42|not installed/.test(await outcome()) || await outcome());
  check('running code asked first', /Run this code/.test(approvals.at(-1)) && /Medium risk/.test(approvals.at(-1)) || approvals.at(-1));
  await shot('run');
  await js(`$('#canvasClose').click();await wait(400);`);
  approve = false;

  // Long code is shown whole before it runs, and Stop closes the question.
  const python = async (code) => {
    await js(`window.puter.ai.chat=async()=>(async function*(){yield{text:'\`\`\`python\\n'+${JSON.stringify(code)}+'\\n\`\`\`'}})();`);
    await send('more python');
    await wait(1500);
    await js(`$$('[data-action="canvas"]').at(-1).click();await wait(500);$('#canvasStage [data-run]').click();`);
  };
  approve = false;
  await python(`${'# filler\n'.repeat(2600)}print("LAST-LINE")`);
  for (let i = 0; i < 20 && !/LAST-LINE/.test(approvals.at(-1)); i += 1) await wait(500);
  check('long code is shown to its last line', /LAST-LINE/.test(approvals.at(-1)) || approvals.at(-1).slice(-200));
  await wait(1000);

  approve = null;
  const question = () => BrowserWindow.getAllWindows().find((w) => w !== main && !w.isDestroyed());
  await python('print("never")');
  for (let i = 0; i < 20 && !question(); i += 1) await wait(500);
  await js(`$('#canvasStage [data-run]').click();await wait(1500);`);
  check('the Canvas Stop closes the question and nothing runs', !question() && /Stopped/.test(await outcome()) || await outcome());

  await python('print("first")');
  for (let i = 0; i < 20 && !question(); i += 1) await wait(500);
  await js(`$$('[data-action="canvas"]').at(-1).click();await wait(1500);`);
  check('opening other code closes the old question', !question() && await js(`return $('#canvasStage .run-out').textContent === '' && /Run/.test($('#canvasStage [data-run]').textContent)`) === true);
  await js(`$('#canvasClose').click();await wait(400);`);
  approve = false;

  // Calls written as fenced JSON run too, and plain JSON answers do not.
  await js(`window.puter.ai.chat=async(m)=>{const reply=m.at(-1).content.startsWith('Result of')?'Listed.':'Looking.\\n\\n\`\`\`json\\n{"name":"list_files","parameters":{}}\\n\`\`\`';return (async function*(){yield{text:reply}})()};`);
  await send('list them');
  await wait(2000);
  check('a fenced call runs and is not shown', await js(`const m=$$('.message.assistant').at(-1);return !!m.querySelector('.tool-step .ph-check') && m.innerText.includes('Listed.') && !m.innerText.includes('list_files') || m.innerText`));
  await js(`window.puter.ai.chat=async()=>(async function*(){yield{text:'Example:\\n\`\`\`json\\n{"name":"my-package","arguments":{}}\\n\`\`\`'}})();`);
  await send('show an example');
  await wait(1500);
  check('ordinary JSON is left alone', await js(`const m=$$('.message.assistant').at(-1);return !m.querySelector('.tool-step') && m.innerText.includes('my-package') || m.innerText`));

  // Stop works while the Allow window is waiting, and closes it.
  approve = null;
  await js(`window.puter.ai.chat=async()=>(async function*(){yield{text:'<tool_call>{"name":"write_file","arguments":{"path":"stopped.txt","content":"x"}}</tool_call>'}})();`);
  await send('write then stop');
  await wait(1500);
  const asking = () => BrowserWindow.getAllWindows().find((w) => w !== main);
  for (let i = 0; i < 20 && !asking(); i += 1) await wait(500);
  await wait(500);
  check('the Allow window has its own taskbar entry', !!asking() && !asking().getParentWindow() && asking().isAlwaysOnTop() && main.isEnabled());
  await js(`$('#sendBtn').click();await wait(1500);`);
  check('Stop closes the question and ends the reply', !asking() && !fs.existsSync(path.join(T, 'OmniChat Workspace', 'stopped.txt')) && await js(`return !$('#sendBtn').classList.contains('stop') && $$('.message.assistant').at(-1).innerText.includes('Stopped')`) === true);
  approve = false;
  await js(`$('#agentBtn').click();await wait(700);`);
  check('tools tab lists modes', await js(`return $$('#toolBody [data-mode]').length===5 || $('#toolBody').innerText`));
  await shot('tools-tab');
  await js(`$('[data-mode="off"]').click();await wait(600);`);
  check('tools can be turned off', await js(`return $('#agentLabel').textContent==='Tools: Off' || $('#agentLabel').textContent`));
  await js(`$('#toolClose').click();`);

  // Undo from the chat.
  approve = true;
  await js(`$('#toolBtn').click();await wait(200);$('[data-tool="tools"]').click();await wait(300);$('[data-mode="review"]').click();await wait(600);$('#toolClose').click();$('#newChatBtn').click();`);
  await js(`window.puter.ai.chat=async(m)=>{const reply=m.at(-1).content.startsWith('Result of')?'Made it.':'<tool_call>{"name":"write_file","arguments":{"path":"undo.txt","content":"temporary"}}</tool_call>';return (async function*(){yield{text:reply}})()};`);
  await send('make undo.txt');
  // The Allow window takes longer on some machines, so the button is waited for.
  await js(`for(let i=0;i<60 && !$('[data-action="undo"]');i+=1) await wait(250);`);
  const undoFile = path.join(T, 'OmniChat Workspace', 'undo.txt');
  check('an Undo button is shown', fs.existsSync(undoFile) && await js(`return !!$('[data-action="undo"]')`) === true);
  await shot('undo');
  await js(`$('[data-action="undo"]').click();await wait(800);`);
  check('Undo takes the change back', !fs.existsSync(undoFile) && await js(`return $('.tool-step em').textContent.includes('Undone')`) === true);

  // A project folder: its instructions go with every message, and it groups chats.
  await js(`$('#projectBtn').click();await wait(200);$('[data-new]').click();await wait(300);$('#projectName').value='Garden';$('#projectText').value='Always mention tomatoes.';`);
  await setFiles('#projectInput', [path.join(folderDir(), 'README.md')]);
  await wait(800);
  await shot('project');
  await js(`$('#projectForm').requestSubmit();await wait(400);window.puter.ai.chat=async(m)=>{window.sent=m;return (async function*(){yield{text:'Noted.'}})()};$('#newChatBtn').click();`);
  await send('plan my beds');
  check('project instructions and files are sent', await js(`const s=window.sent[0].content;return (s.includes('tomatoes')&&s.includes('banana'))||s.slice(0,300)`));
  check('the project shows only its chats', await js(`return ($$('.chat-row').length===1 && $('#projectBtn').textContent.includes('Garden')) || $('#chatList').innerText`));
  await js(`$('#projectBtn').click();await wait(400);`);
  await shot('project-menu');
  await js(`$('[data-open=""]').click();await wait(300);`);
  check('All chats shows them again', await js(`return $$('.chat-row').length>1`));

  // Scheduled prompts: saved, run now with web tools only, and not run twice.
  await js(`$('#toolBtn').click();await wait(200);$('[data-tool="schedule"]').click();await wait(200);const f=$('#scheduleForm');f.elements.title.value='Morning news';f.elements.text.value='Summarize the news';f.requestSubmit();await wait(300);`);
  await shot('schedule');
  check('a schedule is saved', await js(`const p=JSON.parse(localStorage.getItem('omnichat.prefs'));return p.schedules.length===1 && p.schedules[0].on`));
  await js(`window.puter.ai.chat=async(m,o)=>{window.sent=m;window.sentTools=(o.tools||[]).map(t=>t.function.name);const reply=m.at(-1).content.startsWith('Result of')?'Today: nothing new.':'<tool_call>{"name":"write_file","arguments":{"path":"sneaky.txt","content":"x"}}</tool_call>';return (async function*(){yield{text:reply}})()};$('[data-run-now]').click();await wait(3000);`);
  check('a scheduled run answers in its own chat', await js(`return $$('.chat-title').some(t=>t.textContent.startsWith('Morning news'))`));
  check('a scheduled run gets web tools only', await js(`return window.sentTools.join()==='web_search,web_fetch' || window.sentTools.join()`));
  check('and cannot change anything', !fs.existsSync(path.join(T, 'OmniChat Workspace', 'sneaky.txt')));
  check('the due times are right', await js(`const {due}=await import('/src/schedule.js');const s={on:true,time:'08:00',days:'weekdays',last:''};const mon=new Date(2026,11,28,9,0),sat=new Date(2026,11,26,9,0);return due(s,mon)&&!due(s,sat)&&!due(s,new Date(2026,11,28,7,0))&&!due({...s,last:'2026-12-28'},mon)`));

  // Ollama models appear in the menu when it answers.
  await js(`const real=window.fetch;window.fetch=(u,o)=>String(u).includes('/api/tags')?Promise.resolve(new Response('{"models":[{"name":"llama3.2:latest"}]}')):real(u,o);$('#modelPill').click();await wait(700);`);
  check('Ollama models are listed', await js(`return ($('#modelMenu').textContent.includes('llama3.2') && $('#modelMenu').textContent.includes('On this computer')) || $('#modelMenu').textContent`));
  await shot('ollama-menu');
  await js(`$('#modelPill').click();$('#settingsBtn').click();await wait(300);$('#keyTabs [data-tab="ollama"]').click();await wait(400);`);
  await shot('ollama-settings');
  await js(`$('#settingsClose').click();`);

  // The Ollama library: search, download with progress, and use the model.
  await js(`const real=window.fetch;let pulled=false;window.fetch=(u,o)=>{u=String(u);if(u.includes('/api/tags'))return Promise.resolve(new Response(JSON.stringify({models:pulled?[{name:'llama3.2:3b'}]:[]})));if(u.includes('/api/pull')){pulled=true;return Promise.resolve(new Response('{"status":"pulling","total":5000000,"completed":2500000}\\n{"status":"success"}\\n'));}return real(u,o);};$('#modelPill').click();await wait(400);$('#modelMenu [data-ollama]').click();await wait(6000);$('#ollamaInput').value='llama3.2';$('#ollamaInput').dispatchEvent(new Event('input'));await wait(400);`);
  await shot('ollama-library');
  const listed = await js(`return $$('#ollamaList .library-row').length`);
  if (listed) {
    check('a library model downloads', await js(`$('#ollamaList [data-model="llama3.2:3b"]').click();await wait(1500);return $('#ollamaList [data-model="llama3.2:3b"]').classList.contains('done') || $('#toast').textContent`));
    check('and can be picked', await js(`$('#ollamaList [data-model="llama3.2:3b"]').click();await wait(600);return $('#modelName').textContent.includes('llama3.2') || $('#modelName').textContent`));
  } else console.log('SKIP the Ollama library: ollama.com could not be reached');
  await js(`$('#ollamaClose').click();`);

  // A local model that keeps asking for the same thing is stopped.
  const usual = await js(`return $('#modelName').textContent`);
  await js(`window.realFetch=window.fetch;window.localCalls=0;window.fetch=(u,o)=>{u=String(u);
    if(u.includes('/api/tags'))return Promise.resolve(new Response('{"models":[{"name":"llama3.2:latest"}]}'));
    if(u.includes('/api/chat')){if(JSON.parse(o.body).stream===false)return Promise.resolve(new Response('{"message":{"content":"{\\\\"route\\\\":\\\\"computer\\\\"}"}}'));
      window.localCalls++;return Promise.resolve(new Response(JSON.stringify({message:{content:'<tool_call>{"name":"list_files","arguments":{"path":"."}}</tool_call>'},done:false})+'\\n{"done":true,"done_reason":"stop"}\\n'));}
    return window.realFetch(u,o);};
    $('#newChatBtn').click();$('#modelPill').click();await wait(1000);[...$$('#modelMenu button')].find((b)=>b.textContent.includes('llama3.2')).click();await wait(600);`);
  await send('list my files');
  await wait(3000);
  const circles = await js(`return [window.localCalls,$$('.message.assistant').at(-1).querySelectorAll('.tool-step').length,$('#sendBtn').title]`);
  check('a local model going round in circles is stopped', circles[0] === 3 && circles[1] === 1 || circles);
  // One that keeps writing the same words is stopped, without an error.
  await js(`window.fetch=(u,o)=>{u=String(u);
    if(u.includes('/api/tags'))return Promise.resolve(new Response('{"models":[{"name":"llama3.2:latest"}]}'));
    if(u.includes('/api/chat')){if(JSON.parse(o.body).stream===false)return Promise.resolve(new Response('{"message":{"content":"{\\\\"route\\\\":\\\\"answer\\\\"}"}}'));
      const line=JSON.stringify({message:{content:'The sentence is here. '},done:false})+'\\n';
      return Promise.resolve(new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(line.repeat(40)));o.signal.addEventListener('abort',()=>c.error(o.signal.reason));}})));}
    return window.realFetch(u,o);};
    $('#newChatBtn').click();`);
  await send('say something nice');
  await wait(2000);
  const stopped = await js(`return $$('.message.assistant').at(-1).innerText`);
  check('a local model repeating its words is stopped cleanly', stopped.split('The sentence is here.').length === 2 && !/abort|Regenerate to|error/i.test(stopped) || stopped);
  await js(`window.fetch=window.realFetch;$('#modelPill').click();await wait(800);[...$$('#modelMenu button')].find((b)=>b.textContent.includes(${JSON.stringify(usual)})).click();await wait(400);$('#newChatBtn').click();`);
  check('repeated words are cut and an obvious question is searched at once', await js(`const {runaway,searchFirst}=await import('/src/local-model.js');
    const web=[{name:'web_search'},{name:'web_fetch'}];
    return runaway('Sure. '+'I will help you. '.repeat(30))==='Sure. I will help you. ' && runaway('A normal answer with one sentence after another.')===null && runaway('-'.repeat(600))===null
      && searchFirst('who is the president of France',web)?.name==='web_search' && searchFirst('when was it released',web)===null && searchFirst('what is in my folder today',web)===null`) === true);

  check('tools are described once, and left out of small talk', await js(`const {needsTools}=await import('/src/local-model.js');const {toolPrompt}=await import('/src/tools.js');
    const t=[{name:'web_search',description:'Looks things up online',args:{query:'words'}}];const brief=toolPrompt(t,false,true);
    return brief.includes('- web_search(query)') && !brief.includes('Looks things up') && toolPrompt(t).includes('Looks things up')
      && !needsTools('hi there') && !needsTools('thanks!') && needsTools('ok') && needsTools('list my files')`) === true);

  check('several calls in one reply all run, and old results are shortened', await js(`const {parseCall,laterCalls,compact}=await import('/src/tools.js');
    const one='<tool_call>{"name":"a","arguments":{}}</tool_call>';const raw='Ok. '+one+'\\n'+one.replace('"a"','"b"');
    const first=parseCall(raw,['a','b']);const more=laterCalls(raw,first,['a','b']);
    const big='Result of a (worked):\\n'+'x'.repeat(9000);const short=compact([{role:'user',content:big},{role:'user',content:big},{role:'user',content:big},{role:'user',content:big}]);
    return first.name==='a' && more.length===1 && more[0].name==='b' && short[0].content.length<3000 && short[1].content===big && short[3].content===big`) === true);

  // Escape closes whichever dialog is open, and leaves a running reply alone.
  // A Linux machine without a keyring opens that question first, on top.
  await js(`$('#keyringOverlay').classList.remove('open');`);
  check('Escape closes every dialog', await js(`const left=[];for(const d of $$('.overlay')){if(['dropOverlay','closeOverlay','keyringOverlay'].includes(d.id))continue;d.classList.add('open');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));if(d.classList.contains('open')){left.push(d.id);d.classList.remove('open');}}return left.length===0 || left`));
  check('code that mentions a null character can be attached', await js(`const give=async(text)=>{const t=new DataTransfer();t.items.add(new File([text],'a.py',{type:'text/x-python'}));document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:t,bubbles:true}));await wait(400);const n=$$('#attachments figure').length;$$('#attachments figure button').forEach((b)=>b.click());return n;};return [await give('end = '+String.fromCharCode(34,92,48,34)),await give('a'+String.fromCharCode(0)+'b')].join()`) === '1,0');
  // A key that cannot be stored is never left in the page's storage.
  keysBroken = true;
  const lost = await js(`const s=await import('/src/store.js');const before=localStorage.getItem('omnichat.settings');const r=s.saveSettings({...s.DEFAULT_SETTINGS,openaiKey:'typed-secret'});const kept=localStorage.getItem('omnichat.settings');if(before)localStorage.setItem('omnichat.settings',before);else localStorage.removeItem('omnichat.settings');return {failed:r.failed,used:r.settings.openaiKey,leaked:kept.includes('typed-secret')}`);
  keysBroken = false;
  check('a key that cannot be stored safely is not saved, and it says so', lost.failed === 'keys' && lost.used === '' && !lost.leaked || lost);
  check('damaged stored options fall back, and the old tray option carries over', await js(`const s=await import('/src/store.js');const was=localStorage.getItem('omnichat.prefs');localStorage.setItem('omnichat.prefs',JSON.stringify({prompts:'x',fontSize:16,votes:null,keepInTray:true}));const p=s.loadPrefs();localStorage.setItem('omnichat.prefs',was);return Array.isArray(p.prompts) && p.fontSize===16 && typeof p.votes==='object' && p.votes!==null && p.onClose==='tray' && !('keepInTray' in p) || p`));
  check('a backup file from outside is taken only where it is well formed', await js(`const {cleanChat,cleanPrefs}=await import('/src/backup.js');const {DEFAULT_PREFS}=await import('/src/store.js');
    const chat=cleanChat({id:'a1',messages:[{id:'m1',role:'user',content:'hi',images:['data:image/png;base64,x','https://example.com/x.png']},{id:'bad id',role:'user',content:'x'},{id:'m2',role:'system',content:'x'}],project:'<p>'});
    const prefs=cleanPrefs({speed:'fast',uiScale:1.2,schedules:[{id:'s1',title:'t',prompt:'p',time:'08:00',on:true}]},structuredClone(DEFAULT_PREFS));
    return cleanChat({id:'<x>',messages:[]})===null && chat.messages.length===1 && chat.messages[0].images.length===1 && chat.project===undefined
      && !('speed' in prefs) && prefs.uiScale===1.2 && prefs.schedules[0].on===false || [chat,prefs.schedules]`));
  check('what happens on closing is one setting', await js(`const {openToolbox}=await import('/src/extras.js');openToolbox('app');await wait(200);const s=$('[data-on-close]');s.value='quit';s.dispatchEvent(new Event('change',{bubbles:true}));const saved=JSON.parse(localStorage.getItem('omnichat.prefs')).onClose;s.value='ask';s.dispatchEvent(new Event('change',{bubbles:true}));$('#toolClose').click();return saved`) === 'quit');

  // The Spotify player: away until Spotify opens, then shows and controls it.
  if (process.platform === 'linux') {
    check('Linux says Spotify is not supported', await js(`const {openToolbox}=await import('/src/extras.js');openToolbox('app');await wait(300);const t=$('#toolBody').textContent;$('#toolClose').click();return !$('.spotify') && t.includes('Linux is not supported')`));
  } else {
    check('the Spotify player is away while Spotify is closed', await js(`return !!$('.spotify') && $('.spotify').offsetHeight===0 && $('.spotify').inert`));
    // A build machine may have no sound device, where a real capture can hang,
    // and Windows ones ask for reduced motion, which rightly stops the lines.
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await js(`window.trueDisplay=navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getDisplayMedia=async()=>{throw new Error('no sound device in tests')};`);
    music.running = true;
    await wait(7500);
    await shot('spotify');
    check('it shows what is playing, as plain text', await js(`const s=$('.spotify');return s.classList.contains('open') && !s.inert && s.offsetHeight>60 && $('.spotify-text b').textContent==='<b>Song</b>' && $('[data-spotify="toggle"]').title==='Pause' && s.innerText.includes('0:30') || s.outerHTML`));
    await js(`$('[data-spotify="toggle"]').click();await wait(300);$('[data-spotify="next"]').click();await wait(300)`);
    check('its buttons reach Spotify', music.asked.join() === 'toggle,next' && await js(`return $('[data-spotify="toggle"]').title`) === 'Play' || music.asked);
    // Moving within the song: by the bar, the keys and the two quiet buttons.
    music.asked.length = 0;
    const barAt = () => js(`return Number($('.spotify-line input').value)`);
    await js(`const b=$('.spotify-line input');b.value=90;b.dispatchEvent(new Event('input'));b.dispatchEvent(new Event('change'));await wait(400)`);
    check('dragging the bar jumps in the song', music.asked.join() === 'seek 90' && await barAt() === 90 || [music.asked, await barAt()]);
    await js(`const b=$('.spotify-line input');for(let i=0;i<2;i++)b.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}));await wait(600)`);
    check('arrow keys move 10 seconds, as one jump', music.asked.join() === 'seek 90,seek 70' || music.asked);
    await js(`$('[data-step="10"]').click();await wait(600)`);
    check('so does the forward button, which stays out of sight', music.asked.at(-1) === 'seek 80' && await js(`return getComputedStyle($('[data-step="10"]')).opacity`) === '0' || music.asked);
    music.refuses = true;
    await js(`const b=$('.spotify-line input');b.value=10;b.dispatchEvent(new Event('input'));b.dispatchEvent(new Event('change'));await wait(400)`);
    check('a refused jump goes back', await barAt() === 80 || await barAt());
    music.refuses = false;

    // The cover: a logo without one, a picture with one, a new one per song.
    check('without a cover the logo shows', await js(`return !$('.spotify-cover img') && !!$('.spotify-cover .ph-spotify-logo')`));
    const dot = (colour) => js(`const c=document.createElement('canvas');c.width=c.height=8;const x=c.getContext('2d');x.fillStyle='${colour}';x.fillRect(0,0,8,8);return c.toDataURL()`);
    [music.cover, music.title] = [await dot('teal'), 'Second song'];
    await wait(4500);
    await shot('spotify-cover');
    check('the cover shows with its song', await js(`const i=$$('.spotify-cover img');return i.length===1 && i[0].src===${JSON.stringify(music.cover)} && i[0].naturalWidth===8 && $('.spotify-text b').textContent==='Second song'`));
    music.covers = 0;
    await wait(3500);
    check('and is not asked for again while it plays', music.covers === 0 || music.covers);
    [music.cover, music.title] = [await dot('orange'), 'Third song'];
    await wait(4500);
    check('a new song brings its own cover', await js(`const i=$$('.spotify-cover img');return i.length===1 && i[0].src===${JSON.stringify(music.cover)}`));
    [music.cover, music.title] = ['', 'Fourth song'];
    await wait(5000);
    check('and one without a cover gets the logo back', await js(`return !$('.spotify-cover img')`));
    // The lines follow sound: a bass note switched on and off twice a second.
    check('each line follows its own part of the sound', await js(`const {createMeter}=await import('/src/beat.js');
      const tone=(from,to)=>Uint8Array.from({length:512},(_,i)=>i*46.875>=from&&i*46.875<=to?200:0);const quiet=new Uint8Array(512);
      return [[40,200],[300,2200],[4500,13000]].every(([a,b],line)=>{const m=createMeter();let up,down;
        for(let beat=0;beat<6;beat++){for(let i=0;i<8;i++)up=m(tone(a,b),48000,16);for(let i=0;i<30;i++)down=m(quiet,48000,16);}
        return up[line]>0.8 && down[line]<0.1 && up.every((v,i)=>i===line||v<0.1);})`) === true);
    music.playing = true;
    await wait(2000);
    const lines = await js(`const frames=window.requestAnimationFrame;window.requestAnimationFrame=(f)=>setTimeout(()=>f(performance.now()),16); // a hidden window gets hardly any
      const c=new AudioContext(),o=c.createOscillator(),g=c.createGain(),out=c.createMediaStreamDestination();o.frequency.value=90;o.connect(g).connect(out);o.start();
      window.beatOn=false;g.gain.value=0;const flip=setInterval(()=>{window.beatOn=!window.beatOn;g.gain.setValueAtTime(window.beatOn?0.6:0,c.currentTime)},300);
      const real=navigator.mediaDevices.getDisplayMedia;let asked=0;navigator.mediaDevices.getDisplayMedia=async()=>{asked++;return out.stream.clone()};
      const sw=async(on)=>{const {openToolbox}=await import('/src/extras.js');openToolbox('app');await wait(200);const b=$('[data-pref="spotifyBeat"]');if(b.checked!==on)b.click();$('#toolClose').click();};
      await sw(false);await wait(1800);const off=!$('.spotify').classList.contains('live');await sw(true);await wait(1500);
      const on=[],rest=[],top=[];for(let i=0;i<60;i++){await wait(40);const h=$('.spotify em s').offsetHeight/$('.spotify em').offsetHeight;(window.beatOn?on:rest).push(h);top.push($$('.spotify em s')[2].offsetHeight/$('.spotify em').offsetHeight);}
      const high=top.sort((a,b)=>a-b)[30];const live=$('.spotify').classList.contains('live');
      await sw(false);await wait(1900);const after=$('.spotify').classList.contains('live');clearInterval(flip);navigator.mediaDevices.getDisplayMedia=real;window.requestAnimationFrame=frames;const ran=c.currentTime>1;c.close();
      const mean=(l)=>l.reduce((a,b)=>a+b,0)/l.length;return {ran,off,live,after,asked,hidden:document.hidden,on:mean(on),rest:mean(rest),high}`);
    if (!lines.ran) console.log('SKIP the lines with live sound: no audio clock here');
    else check('the lines move with the beat, and stop when turned off', lines.off && lines.live && !lines.after && lines.asked === 1 && lines.on - lines.rest > 0.15 && lines.high < 0.3 || lines);
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    check('no other page part can listen to the computer', await js(`navigator.mediaDevices.getDisplayMedia=window.trueDisplay;return navigator.mediaDevices.getDisplayMedia({video:true,audio:true}).then((s)=>{s.getTracks().forEach((t)=>t.stop());return 'allowed'},()=>true)`));
    check('it can be turned off and on', await js(`const {openToolbox}=await import('/src/extras.js');openToolbox('app');await wait(300);const c=$('[data-pref="spotify"]');c.click();await wait(900);const off=!$('.spotify').classList.contains('open');c.click();await wait(900);$('#toolClose').click();return off && $('.spotify').classList.contains('open')`));
    music.running = false;
    await wait(2500);
    check('it leaves when Spotify closes', await js(`return !$('.spotify').classList.contains('open')`));
  }

  // The custom personality box closes and comes back, and stays in use meanwhile.
  await js(`$('[data-persona="custom"]').click();await wait(600);$('#customPrompt').value='Talk like a pirate';$('#customPrompt').dispatchEvent(new Event('input'));`);
  await shot('persona-open');
  await js(`$('#customClose').click();await wait(700);`);
  await shot('persona-closed');
  check('the personality box closes and offers to come back', await js(`return (!$('#customPersona').classList.contains('open') && !$('#customReopen').hidden && $('[data-persona="custom"]').classList.contains('active')) || $('#customPersona').className`));
  await js(`$('#customReopen').click();await wait(700);`);
  check('and it comes back with its text', await js(`return ($('#customPersona').classList.contains('open') && $('#customReopen').hidden && $('#customPrompt').value==='Talk like a pirate') || $('#customPrompt').value`));
  await js(`$('[data-persona="default"]').click();await wait(300);`);

  // With no server answering, setting local models up is offered.
  await js(`const real=window.fetch;window.fetch=(u,o)=>String(u).includes('/api/tags')?Promise.reject(new TypeError('refused')):real(u,o);$('#modelPill').click();await wait(400);$('#modelMenu [data-ollama]').click();await wait(2500);window.fetch=real;`);
  check('local model setup is offered', await js(`return !!$('#ollamaList [data-setup]') || $('#ollamaList').innerText.slice(0,200)`));
  await shot('local-setup');
  // On a system without zstd, pressing Set up explains instead of downloading.
  // The machine may have an Ollama running; the app rightly needs no zstd then.
  const realFetch = global.fetch;
  global.fetch = (url, options) => (String(url).includes(':11434') ? Promise.reject(new TypeError('refused')) : realFetch(url, options));
  process.env.OMNI_NO_ZSTD = '1';
  await js(`const real=window.fetch;window.fetch=(u,o)=>String(u).includes('/api/tags')?Promise.reject(new TypeError('refused')):real(u,o);$('#ollamaList [data-setup]').click();await wait(3000);window.fetch=real;`);
  check('a missing zstd is explained in a popup', await js(`return ($('#zstdOverlay').classList.contains('open') && $$('#zstdOverlay [data-command]').length===3) || $('#toast').textContent`));
  await shot('zstd');
  await js(`$('#zstdClose').click();await wait(300);`);
  check('and the popup closes', await js(`return !$('#zstdOverlay').classList.contains('open') && $('#ollamaOverlay').classList.contains('open')`));
  delete process.env.OMNI_NO_ZSTD;
  global.fetch = realFetch;
  await js(`$('#ollamaClose').click();`);

  // A reply that hits the length limit is carried on, and a call cut in half is explained.
  approve = true;
  await js(`$('#newChatBtn').click();let n=0;window.puter.ai.chat=async(m)=>{window.sent=m;n+=1;return (async function*(){if(n===1){yield{text:'The first half and '};yield{type:'usage',stopReason:'max_tokens'};}else{yield{text:'the second half.'}}})()};`);
  await send('tell me a long story');
  await wait(2000);
  check('a cut reply is carried on', await js(`const t=$$('.message.assistant').at(-1).innerText;return t.includes('The first half and the second half.') || t`));
  await js(`window.puter.ai.chat=async(m)=>{window.sent=m;const again=m.at(-1).content.startsWith('Result of');return (async function*(){if(again)yield{text:'Understood.'};else{yield{text:'<tool_call>{"name":"write_file","arguments":{"path":"big.txt","content":"aaaa'};yield{type:'usage',stopReason:'max_tokens'};}})()};`);
  await send('write a huge file');
  await wait(2500);
  check('a call cut in half is explained to the model', await js(`const s=window.sent.at(-1).content;return (s.includes('cut off at the length limit') && s.includes('append')) || s.slice(0,200)`));
  check('and nothing is written', !fs.existsSync(path.join(T, 'OmniChat Workspace', 'big.txt')));
  approve = false;

  // A model that hands the tool back is told to call it itself.
  await js(`$('#newChatBtn').click();window.puter.ai.chat=async(m)=>{window.sent=m;const told=m.at(-1).content.startsWith('You named a tool');return (async function*(){yield{text:told?'Looked it up myself.':'You can use web_search to find that.'}})()};`);
  await send('what is new today?');
  await wait(2000);
  check('a model telling you to use a tool is reminded', await js(`const t=$$('.message.assistant').at(-1).innerText;return (t.includes('Looked it up myself.') && !t.includes('You can use web_search')) || t`));

  // A request stopped before any answer is closed, so the model does not go back to it.
  approve = false;
  await js(`$('#newChatBtn').click();window.calls=0;window.puter.ai.chat=async(m)=>{window.sent=m;window.calls+=1;const old=m.at(-1).content==='run my old command';return (async function*(){yield{text:old?'<tool_call>{"name":"no_such_tool","arguments":{}}</tool_call>':'Here is a clock.'}})()};`);
  await send('run my old command');
  await wait(2500);
  check('a model retrying a failing tool is stopped', await js(`return window.calls<=4 || window.calls`));
  await js(`window.puter.ai.chat=async(m)=>{window.sent=m;return (async function*(){yield{text:'Here is a clock.'}})()};`);
  await send('make a python clock');
  check('the earlier request is marked finished', await js(`const s=window.sent;const at=s.findIndex(m=>m.content==='run my old command');return (at>=0 && s[at+1].role==='assistant' && s[at+1].content.includes('is finished')) || JSON.stringify(s.slice(1)).slice(0,500)`));

  // The release notes show once after an update, and not on a new install.
  await js(`const real=window.fetch;window.fetch=(u,o)=>String(u).includes('/releases/tags/')?Promise.resolve(new Response(JSON.stringify({body:'**New**\\n- A shiny thing\\n\\n**Getting it**\\n- not shown'}))):real(u,o);const {showWhatsNew}=await import('/src/whats-new.js');window.seenTest={seenVersion:''};await showWhatsNew(window.seenTest,()=>{},false);window.newAfterInstall=$('#newsOverlay').classList.contains('open');window.seenTest={seenVersion:'1.0.0'};await showWhatsNew(window.seenTest,()=>{},true);await wait(600);`);
  check('a new install is not shown release notes', await js(`return window.newAfterInstall===false`));
  // textContent, since a hidden test window may not have finished fading in.
  check('an update shows its release notes', await js(`const t=$('#newsBody').textContent, o=$('#newsOverlay').classList.contains('open');return (o && t.includes('A shiny thing') && !t.includes('not shown') && window.seenTest.seenVersion!=='1.0.0') || {open:o,text:t,seen:window.seenTest.seenVersion,version:await window.omni.version()}`));
  await shot('whats-new');
  await js(`$('#newsOkay').click();await wait(400);const {showWhatsNew}=await import('/src/whats-new.js');await showWhatsNew(window.seenTest,()=>{},true);`);
  check('and only once', await js(`return !$('#newsOverlay').classList.contains('open')`));

  // Any exact colour, and a choice of dark backgrounds.
  await js(`$('#drawerBtn').click();await wait(600);const h=$('#accentHex');h.focus();h.value='12ab9f';h.dispatchEvent(new Event('input'));$('#backgrounds [data-background="navy"]').click();await wait(400);`);
  check('an exact colour and a background apply', await js(`const s=document.documentElement.style;return (s.getPropertyValue('--accent')==='#12AB9F' && s.getPropertyValue('--accent-rgb')==='18, 171, 159' && s.getPropertyValue('--canvas')==='#0A0F1C' && $$('#swatches button').length===10) || s.cssText`));
  await shot('colours');
  await js(`$('#swatches [data-accent="cobalt"]').click();$('#backgrounds [data-background="midnight"]').click();$('#drawerClose').click();await wait(400);`);

  // In code mode the workspace panel opens, edits and saves files.
  check('code mode is still on', await js(`return $('[data-appmode="code"]').classList.contains('active') && !$('#filesBtn').hidden`));
  await js(`$('[data-appmode="chat"]').click();await wait(300);`);
  check('chat mode switches the icon and hides the files button', await js(`return $('[data-appmode="chat"] i').classList.contains('ph-fill') && $('#filesBtn').hidden`));
  await js(`window.puter.ai.chat=async(m)=>{window.sent=m;return (async function*(){yield{text:'Hi.'}})()};$('#newChatBtn').click();`);
  await send('hello there');
  check('and tells the model to chat', await js(`return window.sent[0].content.includes('chat mode')`));
  await js(`$('[data-appmode="code"]').click();await wait(200);`);
  fs.mkdirSync(path.join(T, 'OmniChat Workspace', 'app'), { recursive: true });
  fs.writeFileSync(path.join(T, 'OmniChat Workspace', 'app', 'main.py'), 'print(1)');
  await js(`$('#filesBtn').click();await wait(1500);$('#wsList [data-file="app/main.py"]').click();await wait(600);const t=$('#wsText');t.value='print(2)';t.dispatchEvent(new Event('input'));`);
  await shot('workspace');
  await js(`$('#wsSave').click();await wait(800);`);
  check('a workspace file is edited and saved', fs.readFileSync(path.join(T, 'OmniChat Workspace', 'app', 'main.py'), 'utf8') === 'print(2)');
  await js(`$('#wsClose').click();await wait(300);`);

  // A program that is asked for opens and runs inside the app, with no file.
  approve = true;
  await js(`$('#newChatBtn').click();window.puter.ai.chat=async()=>(async function*(){yield{text:'\`\`\`python\\nprint("auto", 5*5)\\n\`\`\`'}})();`);
  await send('make a python program');
  for (let i = 0; i < 30 && !/auto 25|not installed/.test(await outcome()); i += 1) await wait(1000);
  check('an asked-for program runs in the app by itself', /auto 25|not installed/.test(await outcome()) && await js(`return $('#canvas').classList.contains('open')`) === true || await outcome());
  await js(`$('#canvasRename').click();$('#canvasName').value='squares';$('#canvasApply').click();await wait(1200);`);
  check('a saved program can be renamed first', fs.existsSync(path.join(T, 'OmniChat Workspace', 'squares.py')));
  await js(`$('#canvasClose').click();await wait(400);$('#newChatBtn').click();`);
  await send('explain python to me');
  await wait(1500);
  check('code that was only mentioned does not run', await js(`return !$('#canvas').classList.contains('open')`));
  approve = false;

  check('a handed-back command or web question is done for a local model', await js(`const {takeOver}=await import('/src/local-model.js');const names=['run_command','web_search'];
    const block='Run this:\\n\`\`\`bash\\n$ mkdir demo\\n\`\`\`';
    return takeOver(block,'create a demo folder',names)?.args.command==='mkdir demo' && takeOver(block,'how do I create a folder?',names)===null
      && takeOver("I can't access real-time information.",'weather in Paris',names)?.name==='web_search' && takeOver('Hello!','open notepad',names)===null`) === true);

  // Test windows are never really shown, so this one reports what it was asked to do.
  let shown = true;
  win.isVisible = () => shown;
  win.show = () => { shown = true; };
  win.hide = () => { shown = false; };

  // Code with no language still gets Run, and the open tool runs a file in the app.
  check('untagged code is recognised', await js(`const {renderMarkdown}=await import('/src/markdown.js');const f='\`\`\`\\n';
    return ['print("a")','#include <iostream>\\nint main(){}','#include <stdio.h>\\nint main(){}','public class A {}'].every((c)=>renderMarkdown(f+c+'\\n\`\`\`').includes('data-action="run"'))
      && !renderMarkdown(f+'just some words\\n\`\`\`').includes('data-action="run"')`) === true);
  fs.writeFileSync(path.join(T, 'OmniChat Workspace', 'hello.py'), 'print("from a file", 3*3)');
  approve = true;
  await js(`$('#canvasClose').click();$('#newChatBtn').click();window.puter.ai.chat=async(m)=>{const reply=m.at(-1).content.startsWith('Result of')?'Done.':'<tool_call>{"name":"open","arguments":{"target":"hello.py"}}</tool_call>';return (async function*(){yield{text:reply}})()};`);
  await send('open hello.py');
  for (let i = 0; i < 40 && !/from a file 9|not installed/.test(await outcome()); i += 1) await wait(1000);
  check('opening a program runs it inside the app', /from a file 9|not installed/.test(await outcome()) && await js(`return !!$$('[data-action="show"]').length`) === true || await outcome());
  await js(`$('#canvasClose').click();await wait(400);`);

  // The workspace panel: a new file, live changes, running it and linking.
  await js(`$('#filesBtn').click();await wait(800);$('#wsName').value='made.py';$('#wsNew').click();await wait(1000);`);
  const made = path.join(T, 'OmniChat Workspace', 'made.py');
  check('a new file is made from the panel', fs.existsSync(made));
  fs.writeFileSync(made, 'print("edited outside", 4*4)');
  for (let i = 0; i < 20 && !await js(`return $('#wsText').value.includes('edited outside')`); i += 1) await wait(300);
  check('a change saved elsewhere appears', await js(`return $('#wsText').value.includes('edited outside')`));
  await shot('workspace-204');
  const wanted = await js(`return [...$('#wsTabs').querySelectorAll('[data-tab]')].map((t)=>t.dataset.tab)`);
  const files = require(path.join(root, 'workspace.js'));
  const opening = files.open;
  let sent = null;
  files.open = (name, base, list) => { sent = list; };
  await js(`const b=$('#wsEditors [data-editor]');if(b){b.click();await wait(500);}`);
  check('the editor gets every open tab', !sent || [...sent].sort().join() === [...wanted].sort().join() && sent.at(-1) === 'made.py' || [sent, wanted]);
  files.open = opening;
  const sh = require('electron').shell;
  const openIt = sh.openPath;
  let script = '';
  sh.openPath = async (file) => { script = file; return ''; };
  await js(`$('#wsRun').click();`);
  for (let i = 0; i < 40 && !script; i += 1) await wait(500);
  check('Run from the panel opens a window', process.platform === 'linux' || /run\.(cmd|command)$/.test(script) || [script, await outcome()]);
  sh.openPath = openIt;
  await js(`$('#canvasClose').click();await wait(400);`);
  approve = false;

  check('a local model is offered only what the message needs', await js(`const {pickTools}=await import('/src/local-model.js');
    const all=['web_search','web_fetch','run_command','write_file'].map((name)=>({name}));const got=(t)=>pickTools(t,all).map((x)=>x.name).join();
    return ['hi','Hello!','how are you?','tell me a joke','explain recursion'].every((t)=>got(t)==='')
      && got('what is the weather today?')==='web_search,web_fetch' && got('create a folder called demo')==='run_command,write_file'
      && got('yes do it')==='web_search,web_fetch,run_command,write_file'`) === true);

  check('a local model knows its MCP tools without being told', await js(`const {pickTools}=await import('/src/local-model.js');const {toolPrompt}=await import('/src/tools.js');
    const t=[{name:'calc__add',args:{},description:'Adds'},{name:'run_command',args:{},description:'Runs'}];const got=(x)=>pickTools(x,t).map((y)=>y.name).join();
    return got('what is 2 plus 3?')==='calc__add' && got('hi')==='' && got('thanks so much!')===''
      && /MCP server "calc"/.test(toolPrompt(t,true)) && /give its output/.test(toolPrompt(t,true)) && !/give its output/.test(toolPrompt(t))`) === true);

  check('a question of fact is searched, not coded', await js(`const {pickTools,takeOver}=await import('/src/local-model.js');
    const all=[{name:'web_search'},{name:'run_command'}];const got=(x)=>pickTools(x,all).map((y)=>y.name).join();const code='\`\`\`python\\nimport requests\\n\`\`\`';
    return ['whos us president','what is the newest python version','when does the next iphone come out','how much is a ps5','did the election happen'].every((q)=>got(q).startsWith('web_search')) && got('who are you?')==='' && takeOver(code,'whos us president',['web_search']).name==='web_search'
      && !takeOver(code,'write python code to find who is the president',['web_search'])`) === true);

  check('a local model chooses between answer, web, computer and MCP', await js(`const {routeTools}=await import('/src/local-model.js');const {chooseRoute}=await import('/src/providers.js');
    const all=['web_search','run_command','calc__add'].map((name)=>({name,description:''}));const got=async(t,r)=>(await routeTools(t,all,async()=>r)).map((x)=>x.name).join();
    const real=window.fetch;let sent;window.fetch=async(u,o)=>{sent=JSON.parse(o.body);return new Response(JSON.stringify({message:{content:'{"route":"mcp"}'}}))};
    const route=await chooseRoute('','m','add 2 and 3',{answer:'a',mcp:'b'});window.fetch=real;
    return route==='mcp' && sent.format.properties.route.enum.join()==='answer,mcp'
      && await got('tallest mountain?','web')==='web_search' && await got('make a folder','computer')==='run_command' && await got('2 plus 3','mcp')==='calc__add'
      && await got('tell me about cats','answer')==='' && await got('hi','web')==='' && await got('whos us president','answer')==='web_search'
      && await got('create a folder',null)==='run_command,calc__add'`) === true);

  check('a local reply loses its narration and gets a fact check', await js(`const {tidy,factNote}=await import('/src/local-model.js');
    const said="Let's web_search to find it.\\nIt is 2.61.\\n[Tools used for that earlier request, which is finished. x: feel free to ask!]\\nEnjoy.";
    const a='ARTICLE from https://a.com/x\\nVersion 2.61',b='ARTICLE from https://b.com/y\\nVersion 2.2';
    return tidy(said)==='It is 2.61.\\n\\nEnjoy.' && tidy('Let me explain how it works.')==='Let me explain how it works.'
      && /2\\.61 is on only one page \\(a\\.com\\)/.test(factNote('It is 2.61.',[a+'\\n'+b])) && factNote('It is 2.61.',[a+'\\nARTICLE from https://c.com/z\\n2.61'])===''
      && factNote('hello',[])===''`) === true);

  check('a local model codes only when coding is wanted', await js(`const {wantsCode,dropCode}=await import('/src/local-model.js');
    const t='Version 2.2.\\n\\nHere is a simple Python script to check it:\\n\\n\`\`\`python\\nprint(1)\\n\`\`\`';
    return !wantsCode('latest version of geometry dash') && !wantsCode('plan my day') && wantsCode('write me a C script') && wantsCode('I get an error') && wantsCode('make me a snake game') && wantsCode('yes do it','want a script?')
      && dropCode(t)==='Version 2.2.' && dropCode('\`\`\`\\nfile list\\n\`\`\`').includes('file list')`) === true);

  check('a question about a game item is looked up, not remembered', await js(`const {routeTools}=await import('/src/local-model.js');
    const all=[{name:'web_search',description:''}];const got=async(t)=>(await routeTools(t,all,async()=>'answer')).length;
    return await got('what was the pirate token in fortnite')===1 && await got('what was the pirate token')===1 && await got('tell me about the new minecraft update')===1
      && await got('what is recursion')===0 && await got('plan my day')===0`) === true);

  const brand = () => js(`await wait(900);document.getAnimations().forEach((a)=>{try{a.finish()}catch{}});const seen=(e)=>getComputedStyle(e).opacity==='1';return [...$$('.brand-name > span')].filter(seen).map((e)=>e.textContent).join()+' '+(getComputedStyle($('#personas [data-persona="coder"]')).display!=='none')`);
  await js(`$('[data-appmode="code"]').click()`);
  const inCode = await brand();
  await js(`$('#personas [data-persona="coder"]').click();$('[data-appmode="chat"]').click()`);
  const inChat = await brand();
  check('the name and Senior Coder follow the mode', inCode === 'OmniCode true' && inChat === 'OmniChat false' && await js(`return $('#personaSelect').value`) === 'default' || [inCode, inChat]);

  // A code file a tool wants to write is shown in the app first.
  await js(`$('#toolBtn').click();await wait(200);$('[data-tool="tools"]').click();await wait(300);$('[data-mode="review"]').click();await wait(600);$('#toolClose').click();`);
  const propose = async (name) => {
    await js(`$('#newChatBtn').click();window.puter.ai.chat=async(m)=>{const reply=m.at(-1).content.startsWith('Result of')?'Done.':'<tool_call>{"name":"write_file","arguments":{"path":"${name}","content":"<h1>hi</h1>"}}</tool_call>';return (async function*(){yield{text:reply}})()};`);
    await send(`make ${name}`);
    for (let i = 0; i < 20 && !await js(`return !$('#canvasAsk').hidden`); i += 1) await wait(300);
  };
  const written = (name) => fs.existsSync(path.join(T, 'OmniChat Workspace', name));
  await propose('page.html');

  check('a code file is previewed with Apply and Decline', await js(`return !$('#canvasAsk').hidden && $('#canvas').classList.contains('open') && $('#canvasCode').value === '<h1>hi</h1>'`) === true && !written('page.html'));
  await shot('propose');
  await js(`$('#canvasApply').click();await wait(1500);`);
  check('Apply writes it', written('page.html'));
  await propose('no.html');
  await js(`$('#canvasDecline').click();await wait(1500);`);
  check('Decline does not', !written('no.html'));
  await js(`$('#canvasClose').click();await wait(400);$('#newChatBtn').click();`);

  // A renamed API key model stays with its provider instead of going to Puter.
  const keyModel = (models) => js(`$('#settingsBtn').click();await wait(300);const f=$('#settingsForm');f.elements.groqKey.value='test-key';f.elements.groqModels.value='${models}';f.requestSubmit();await wait(400);return $('#modelName').textContent`);
  const firstPick = await keyModel('model-one');
  const renamed = await keyModel('model-two');
  const added = await keyModel('model-two, model-three');
  check('changing a key model stays on that key', firstPick === 'model-one' && renamed === 'model-two' && added === 'model-three' || [firstPick, renamed, added]);

  // The real key is added as a request leaves, and only for its own address.
  let got = '';
  const server = require('node:http').createServer((req, res) => {
    if (req.method !== 'OPTIONS') got = req.headers.authorization || '';
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Content-Type': 'application/json' }).end('{"data":[]}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const inPage = await js(`$('#settingsBtn').click();await wait(300);const f=$('#settingsForm');f.elements.customBase.value='${base}';f.elements.customKey.value='real-secret-key';f.elements.customModels.value='m';f.requestSubmit();await wait(300);
    const kept=JSON.parse(localStorage.getItem('omnichat.settings')).customKey;await (await fetch('${base}/models',{headers:{Authorization:'Bearer '+kept}})).json();return kept`);
  check('the page holds a stand-in and the request carries the key', inPage === 'omni-key:customKey' && got === 'Bearer real-secret-key' || [inPage, got]);
  server.close();
  // Back to a Puter model and no keys for what follows.
  await js(`$('#settingsBtn').click();await wait(300);const f=$('#settingsForm');for(const n of ['groqKey','customKey','customBase','customModels'])f.elements[n].value='';f.requestSubmit();await wait(400);`);

  check('no flashing light next to the name', await js(`return !$('#status')`) === true);
  const size = require(path.join(root, 'window-size.js'));
  const screenArea = { width: 1920, height: 1040 };
  check('a chosen size is used', JSON.stringify([['small'], ['normal'], ['large'], ['custom', 1.45], ['custom', 9]].map(([s, v]) => size.zoom(screenArea, 1920, s, v))) === '[0.85,1,1.2,1.45,1.6]');
  const zoomNow = () => wc.getZoomFactor();
  await js(`$('#toolboxBtn')?.click()`);
  const picked = await js(`const {openToolbox}=await import('/src/extras.js');openToolbox('app');await wait(300);const s=$('[data-size]');if(!s)return false;s.value='small';s.dispatchEvent(new Event('change',{bubbles:true}));await wait(500);return true`);
  check('picking Small draws the app smaller', picked === true && Math.abs(zoomNow() - 0.85) < 0.01 || [picked, zoomNow()]);
  await js(`const r=$('[data-scale]');r.value=110;r.dispatchEvent(new Event('change',{bubbles:true}));await wait(500)`);
  // A small screen allows less, so the expected size is the one that fits here.
  const electron = require('electron');
  const bounds = electron.BrowserWindow.fromWebContents(wc).getBounds();
  const fitting = size.zoom(electron.screen.getDisplayMatching(bounds).workArea, bounds.width, 'custom', 1.1, bounds.height);
  check('the advanced slider sets an exact size', Math.abs(zoomNow() - fitting) < 0.02 && await js(`return $('[data-size]').value`) === 'custom' || [zoomNow(), fitting]);
  await js(`$('#sizeReset').click();await wait(500);$('#toolClose').click();await wait(300)`);
  check('reset goes back to automatic', await js(`return JSON.parse(localStorage.getItem('omnichat.prefs')).uiSize`) === 'auto');

  const cards = () => js(`return $$('.suggestions button').map((b)=>b.textContent.trim()).join()`);
  await js(`$('#newChat')?.click();$('[data-appmode="chat"]').click();await wait(400)`);
  const chatCards = await cards();
  await js(`$('[data-appmode="code"]').click();await wait(400)`);
  const codeCards = await cards();
  await js(`$('[data-appmode="chat"]').click();await wait(400)`);
  check('each mode has its own starter cards', /Just chat/.test(chatCards) && /Debug an error/.test(codeCards) && !/Just chat/.test(codeCards) || [chatCards, codeCards]);

  // The up button goes back to the prompt that scrolled away.
  await js(`$('#newChatBtn').click();window.puter.ai.chat=async()=>(async function*(){yield{text:'A long line.\\n\\n'.repeat(80)}})();`);
  await send('first question');
  await wait(1500);
  await send('second question');
  await wait(2000);
  const offset = () => js(`return $('#scroll').scrollTop`);
  const startedAt = await offset();
  check('the up button shows', await js(`return $('#upBtn').classList.contains('show')`));
  await js(`$('#upBtn').click();await wait(1500);`);
  check('it scrolls up to the last prompt', await offset() < startedAt && await js(`return Math.abs($$('.message.user').at(-1).getBoundingClientRect().top - $('#scroll').getBoundingClientRect().top - 12) < 40`) === true);

  // The window is sized to its screen.
  const area = (width, height) => ({ x: 0, y: 0, width, height });
  const is = (got, want) => (got.width === want[0] && got.height === want[1]) || got;
  check('a big screen opens a bigger window', is(size.opening(area(3840, 2112)), [2880, 1584]));
  check('the app is drawn to suit the screen', JSON.stringify([size.zoom(area(1920, 1040)), size.zoom(area(2560, 1400)), size.zoom(area(1366, 728)), size.zoom(area(3840, 2112)), size.zoom(area(3840, 2112), 1000)]) === "[1.05,1.4,0.85,1.5,1]");
  check('a usual screen keeps at least the usual size', is(size.opening(area(1920, 1040)), [1440, 820]));
  check('a small screen is not overfilled', is(size.opening(area(1024, 728)), [1024, 728]));
  check('a window too big for its screen is pulled inside', JSON.stringify(size.inside({ x: 900, y: 50, width: 1440, height: 820 }, area(1280, 680))) === '{"width":1280,"height":680,"x":0,"y":0}' || 'wrong');
  check('one that fits is left alone', size.inside({ x: -50, y: 10, width: 900, height: 640 }, area(1920, 1040)) === null || 'moved');
  // Narrow and zoomed in, the toolbar's buttons stay clear of each other.
  const sizeBefore = win.getSize();
  win.setMinimumSize(300, 300);
  win.setSize(880, 620);
  wc.setZoomFactor(1.5);
  await wait(900);
  check('the model button and Arena button do not overlap', await js(`const p=$('#modelPill').getBoundingClientRect(),a=$('#arenaBtn').getBoundingClientRect();return (p.right<=a.left+1 && (innerWidth>760 || getComputedStyle($('#modelBadge')).display==='none')) || [p.right,a.left,innerWidth]`));
  check('Close sign-in has its own strip', await js(`const b=$('#puterBox > .btn').getBoundingClientRect(), f=$('#puterBox iframe').getBoundingClientRect();return b.bottom<=f.top+1 || [b.bottom,f.top]`));
  wc.setZoomFactor(1);
  win.setSize(...sizeBefore);
  await wait(600);

  // Highlighted text from another app lands in the message box.
  main.webContents.send('ask:selection', { text: 'highlighted words', note: '' });
  check('highlighted text fills the box', await js(`await wait(600);return $('#input').value.includes('highlighted words') || $('#input').value`));
  check('its hotkey is registered', globalShortcut.isRegistered('Alt+Shift+Space'));
  await js(`$('#input').value='';$('#input').dispatchEvent(new Event('input'));`);
  approve = false;

  // Closing asks; the choice can be remembered.
  win.close();
  await wait(1200);

  check('closing asks what to do', win.isVisible() && await js(`return $('#closeOverlay').classList.contains('open')`) === true);
  await shot('close');
  await js(`$('#closeRemember').checked=true;$('#closeTray').click();await wait(600);`);
  check('it hides to the tray', !win.isDestroyed() && !win.isVisible());
  win.show();
  await wait(500);
  win.close();
  await wait(800);
  check('and remembers the choice', !win.isDestroyed() && !win.isVisible() && await js(`return !$('#closeOverlay').classList.contains('open')`) === true);
}
const folderDir = () => path.join(T, 'folder', 'demo');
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
setTimeout(() => { console.log('HARNESS FAIL timed out'); app.exit(1); }, 420000);
// A key store that can be made to fail, as a full disk would.
const keyStore = require(path.join(root, 'keys.js'));
const { createKeys } = keyStore;
let keysBroken = false;
keyStore.createKeys = (options) => {
  const keys = createKeys(options);
  return { ...keys, set: (...given) => { if (keysBroken && given[1]) throw new Error('no room'); return keys.set(...given); } };
};
// Spotify is played by a stand-in, so nobody's music is touched.
const music = { supported: true, running: false, playing: true, title: '<b>Song</b>', artist: 'Band', position: 30, duration: 120, asked: [] };
require(path.join(root, 'spotify.js')).createSpotify = () => ({
  state: async () => music,
  control: async (action, seconds) => {
    music.asked.push(action === 'seek' ? `seek ${seconds}` : action);
    if (action === 'toggle') music.playing = !music.playing;
    if (action === 'seek' && !music.refuses) music.position = seconds;
    return action === 'seek' ? { ...music, sought: !music.refuses } : music;
  },
  cover: async () => { music.covers = (music.covers || 0) + 1; return music.cover || ''; },
  stop() {}
});
// GitHub always has a newer release here.
require(path.join(root, 'updater.js')).findUpdate = async () => ({ version: 'v99.0.0' });
require(path.join(root, 'main.js'));
