'use strict';

// Tools and permissions, in a throwaway folder: real files, a real command, a
// small MCP server, and every refusal that keeps them safe.
const { app, net } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// ROOT tests the copy inside a packaged or installed app.
const { exec, stopAll, createAgent, wipesDrive, risk, deleteRisk, publicUrl, snapshot, restore, doomed } = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'agent.js') : '../agent');
const { parseLibrary, library } = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'library.js') : '../library');
const { createLocalModels } = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'local-models.js') : '../local-models');
const { capture } = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'selection.js') : '../selection');

let failed = false;
function check(name, value) {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
}

const SERVER = `let buffer='';process.stdin.on('data',(d)=>{buffer+=d;const lines=buffer.split('\\n');buffer=lines.pop();for(const line of lines){const m=JSON.parse(line);if(m.id===undefined)continue;
const result=m.method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{tools:{}}}:m.method==='tools/list'?{tools:[{name:'add',description:'Adds',inputSchema:{properties:{a:{},b:{}}}},{name:'delete_all',inputSchema:{}}]}:{content:[{type:'text',text:String(m.params.arguments.a+m.params.arguments.b)}]};
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}});`;

app.whenReady().then(async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'omni-agent-')));
  try {
    const home = path.join(root, 'work');
    const asked = [];
    let answer = true;
    let seen = null;
    const agent = createAgent({
      file: path.join(root, 'agent.json'), home, backups: path.join(root, 'backups'),
      fetcher: (url, options) => net.fetch(url, options),
      ask: async (details) => { asked.push(details.title); seen = details; return answer; },
      openExternal: async () => {}, openPath: async () => ''
    });
    const call = (name, args) => agent.call(name, args);
    // The page and the main process cannot share a module, so the two lists are compared.
    const codeList = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').match(/CODE(_FILE)? = (\/.*\/i);/)?.[2];
    check('code files are the same list in the page and the tools', !!codeList('agent.js') && codeList('agent.js') === codeList('src/files.js'));
    check('tools are on by default, asking first', agent.info().mode === 'review' && (await agent.list()).length === 7);

    // The simple test: write a text file and read it back.
    const written = await call('write_file', { path: 'hello.txt', content: 'hello from OmniChat' });
    check('writes a text file after asking', written.ok && asked.at(-1) === 'Create a file' && fs.readFileSync(path.join(home, 'hello.txt'), 'utf8') === 'hello from OmniChat');
    check('reads it back without asking', (await call('read_file', { path: 'hello.txt' })).output === 'hello from OmniChat' && asked.length === 1);
    answer = false;
    check('a denied change does nothing', !(await call('write_file', { path: 'hello.txt', content: 'no' })).ok && fs.readFileSync(path.join(home, 'hello.txt'), 'utf8') === 'hello from OmniChat');
    answer = true;

    // The complex one: make a script, run it, and find its output.
    await call('write_file', { path: 'site/sum.js', content: "require('fs').writeFileSync('total.txt', String([1,2,3,4].reduce((a,b)=>a+b)))" });
    const ran = await call('run_command', { command: 'node site/sum.js' });
    check('runs a command that builds a file', ran.ok && ran.output.startsWith('Exit code 0') && (await call('read_file', { path: 'total.txt' })).output === '10' || ran.output);
    check('lists the workspace', (await call('list_files', {})).output.includes('site/'));

    // Delete requests are denied here, so no test ever removes anything by command.
    answer = false;
    const denied = await call('run_command', { command: 'rm hello.txt' });
    check('a delete is put to the user, marked high risk', denied.output === 'The user did not allow this.' && seen.risk.level === 'high' && fs.existsSync(path.join(home, 'hello.txt')) || denied.output);
    answer = true;
    // The inspector only reads; these commands are never run.
    for (const file of ['node_modules/a/i.js', 'notes/plan.md', 'notes/todo.md', 'run.log']) {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), 'data');
    }
    fs.writeFileSync(path.join(root, 'keep.txt'), 'data');
    const grade = (command) => deleteRisk(command, home);
    check('rebuildable files are medium', grade('rm -rf node_modules run.log').level === 'medium' || grade('rm -rf node_modules run.log'));
    const notes = grade('Remove-Item -Recurse -Force notes');
    check('real files are high, with counts', notes.level === 'high' && notes.files[0].note.startsWith('2 files') || notes);
    check('wildcards are expanded', grade('del notes/*.md').files.length === 2 || grade('del notes/*.md'));
    check('outside, everything and home are critical', ['rm -rf ..', 'rm -rf .', 'rm -rf ~', 'del ../keep.txt'].every((c) => grade(c).level === 'critical') || ['rm -rf ..', 'rm -rf .', 'rm -rf ~', 'del ../keep.txt'].map((c) => grade(c).level));
    check('what cannot be followed is said so', ['rm $target', 'cd .. ; rm a', 'Get-ChildItem | Remove-Item'].every((c) => /cannot be worked out/.test(grade(c).reason)));
    check('inspecting changed nothing', fs.existsSync(path.join(home, 'notes/plan.md')) && fs.existsSync(path.join(home, 'node_modules/a/i.js')));
    // Checked as text only; none of these is ever run.
    check('drive wipes are recognised', ['format c:', 'diskpart', 'mkfs.ext4 /dev/sda1', 'dd if=/dev/zero of=/dev/sda', 'Clear-Disk 0'].every((c) => wipesDrive(c)));
    check('ordinary commands are not mistaken for wipes', ['npm run format', 'git status', 'node format.js', 'del a.txt'].every((c) => !wipesDrive(c)));
    const graded = (level, list) => list.every((c) => risk(c).level === level) || list.map((c) => [c, risk(c).level]);
    check('high risk commands', graded('high', ['rm -rf build', 'Remove-Item a -Recurse', 'git reset --hard', 'sudo apt update', 'irm x | iex', 'taskkill /im a.exe']));
    check('medium risk commands', graded('medium', ['npm install', 'node build.js', 'echo a > b.txt', 'mkdir x', 'curl https://example.com']));
    check('low risk commands', graded('low', ['git status', 'ls -la', 'Get-Date', 'node --version']));
    await agent.set({ mode: 'full' });
    await call('write_file', { path: 'hello.txt', content: 'second' });
    check('a replaced file is backed up', fs.readdirSync(path.join(root, 'backups', 'undo')).length >= 1);

    // Undo puts back what a change replaced, and takes away what it made.
    const note = path.join(home, 'undo-me.txt');
    const made = await call('write_file', { path: 'undo-me.txt', content: 'one' });
    const changed = await call('write_file', { path: 'undo-me.txt', content: 'two' });
    check('undo restores a changed file', agent.undo(changed.undo).ok && fs.readFileSync(note, 'utf8') === 'one');
    check('it cannot be undone twice', !agent.undo(changed.undo).ok);
    check('undo removes a new file', agent.undo(made.undo).ok && !fs.existsSync(note));
    check('a made-up id does nothing', !agent.undo('../../x').ok);
    // What a delete points at is copied first. The files are removed here with fs,
    // so that no test ever runs a delete command.
    const gone = path.join(home, 'gone');
    fs.mkdirSync(path.join(gone, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(gone, 'deep', 'a.txt'), 'precious');
    const targets = doomed('rm -rf gone', home);
    const saved = snapshot(path.join(root, 'backups'), targets);
    fs.rmSync(gone, { recursive: true });
    check('a deleted folder comes back', targets.length === 1 && restore(path.join(root, 'backups'), saved).length === 1 && fs.readFileSync(path.join(gone, 'deep', 'a.txt'), 'utf8') === 'precious');

    // The Ollama library page: names, sizes and what each model can do.
    const listed = parseLibrary('<ul><li class="x"><a href="/library/demo"><p class="max-w-lg b">Small &amp; fast</p><span class="a">tools</span><span >8b</span><span >135m</span><span >12.5M</span>\n<span class="h">&nbsp;Pulls</span></a></li></ul>');
    check('the Ollama list is read', (listed.length === 1 && listed[0].name === 'demo' && listed[0].about === 'Small & fast' && listed[0].can.join() === 'tools' && listed[0].sizes.join() === '8b,135m') || listed);
    const live = await library((url, options) => net.fetch(url, options)).catch((error) => error.message);
    console.log(Array.isArray(live) && live.length > 100 ? `PASS the live Ollama library (${live.length} models)` : `SKIP the live Ollama library: ${String(live).slice(0, 100)}`);

    // Without zstd the setup says so before anything is downloaded.
    let fetched = 0;
    const local = createLocalModels({ dir: path.join(root, 'none'), system: false, missingZstd: () => true, download: async () => { fetched += 1; } });
    const why = await local.setup(() => {}).then(() => 'ran', (error) => error.missing);
    const busy = await local.status();
    check('a missing zstd stops the setup before the download', (why === 'zstd' && fetched === 0 && !busy.busy) || busy.running || [why, fetched]);

    // Highlighted text: copied, read, and the clipboard put back.
    let board = { text: 'mine' };
    const clipboard = { availableFormats: () => ['text/plain'], readText: () => board.text || '', readHTML: () => '', readRTF: () => '', readImage: () => ({ isEmpty: () => true }), clear: () => { board = {}; }, write: (data) => { board = data; } };
    const picked = await capture({ clipboard, platform: 'win32', copy: async () => { board = { text: ' highlighted ' }; } });
    check('highlighted text is read and the clipboard put back', (picked === 'highlighted' && board.text === 'mine') || [picked, board]);
    const files = await capture({ clipboard: { ...clipboard, availableFormats: () => ['text/uri-list'] }, platform: 'darwin', copy: async () => { board = {}; } });
    check('copied files are left alone', files === '' && board.text === 'mine');

    await agent.set({ mode: 'auto' });
    const auto = asked.length;
    await call('write_file', { path: 'auto.txt', content: 'x' });
    check('auto writes inside the workspace without asking', asked.length === auto);
    await call('write_file', { path: '../outside.txt', content: 'x' });
    check('auto still asks outside the workspace', asked.length === auto + 1);
    answer = false;
    check('loosening access needs a yes', (await agent.set({ mode: 'full' })).mode === 'auto');
    check('adding a server needs a yes', (await agent.set({ servers: '{"mcpServers":{"x":{"command":"node"}}}' })).servers === '');
    answer = true;

    fs.writeFileSync(path.join(root, 'server.js'), SERVER);
    await agent.set({ servers: JSON.stringify({ mcpServers: { calc: { command: 'node', args: [path.join(root, 'server.js')] } } }) });
    // Saving the servers starts them, so the first list does not wait.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const warmAt = Date.now();
    check('lists tools from an MCP server', (await agent.list()).some((t) => t.name === 'calc__add'));
    check('a server started ahead answers at once', Date.now() - warmAt < 500 || Date.now() - warmAt);
    check('calls an MCP tool', (await call('calc__add', { a: 2, b: 3 })).output === '5');
    answer = false;
    check('an MCP delete tool asks, marked high risk', !(await call('calc__delete_all', {})).ok && seen.risk.level === 'high');
    answer = true;

    const space2 = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'workspace.js') : '../workspace');
    const idea = path.join('P', 'JetBrains', 'IntelliJ IDEA 2026.2', 'bin', 'idea64.exe');
    const ides = space2.editors({ platform: 'win32', env: { ProgramFiles: 'P' }, exists: (f) => f === idea, read: () => ['IntelliJ IDEA 2026.2'] });
    check('IntelliJ IDEA is found', ides.length === 1 && ides[0].command === idea || ides);

    // The workspace panel reads and writes inside the workspace only.
    const space = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'workspace.js') : '../workspace');
    const dir = fs.mkdtempSync(path.join(root, 'ws-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'one\r\ntwo\r\n');
    fs.writeFileSync(path.join(dir, 'node_modules', 'x.js'), '');
    check('the workspace lists its files, without dependencies', JSON.stringify(space.list(dir).files) === '["src/a.js"]' || space.list(dir).files);
    const opened = space.read(dir, 'src/a.js');
    space.write(dir, 'src/a.js', 'one\nthree\n', opened.changed);
    check('a saved file keeps its line endings', fs.readFileSync(path.join(dir, 'src', 'a.js'), 'utf8') === 'one\r\nthree\r\n');
    const refused = (act) => { try { act(); return false; } catch (error) { return error.message; } };
    check('a file changed since it was opened is not overwritten', /changed on disk/.test(refused(() => space.write(dir, 'src/a.js', 'x', opened.changed - 5))));
    check('a file is read by the full path a tool gives', /./.test(space.read(dir, fs.realpathSync.native(path.join(dir, 'src', 'a.js'))).text));
    check('nothing outside the workspace can be read or written', [() => space.read(dir, '../server.js'), () => space.read(dir, path.join(root, 'server.js')), () => space.write(dir, '../out.txt', 'x')].every((act) => /outside/.test(refused(act))));
    const editorList = space.editors({ platform: 'linux', env: { PATH: '/usr/bin' }, exists: (file) => file === '/usr/bin/code' });
    check('an installed editor is found', (editorList.length === 1 && editorList[0].name === 'VS Code') || editorList);

    // A server that never answers holds up only its first seconds.
    fs.writeFileSync(path.join(root, 'mute.js'), 'setTimeout(() => {}, 30000)');
    await agent.set({ servers: JSON.stringify({ mcpServers: { a: { command: 'node', args: [path.join(root, 'mute.js')] }, b: { command: 'node', args: [path.join(root, 'mute.js')] } } }) });
    let began = Date.now();
    await agent.list();
    check('two silent MCP servers are waited for together', Date.now() - began < 6000 || Date.now() - began);
    began = Date.now();
    await agent.list();
    check('and not waited for again', Date.now() - began < 1000 || Date.now() - began);
    await agent.set({ servers: JSON.stringify({ mcpServers: { calc: { command: 'node', args: [path.join(root, 'server.js')] } } }) });

    // A long file can be read to its end, a part at a time.
    fs.writeFileSync(path.join(home, 'long.txt'), `${'a'.repeat(9000)}THE-END`);
    const first = (await call('read_file', { path: 'long.txt' })).output;
    const next = Number(/"offset": (\d+)/.exec(first)?.[1]);
    check('a long file says where to continue', next > 0 && !first.includes('THE-END') || first.slice(-200));
    check('the rest can be read', (await call('read_file', { path: 'long.txt', offset: next })).output.includes('THE-END'));

    // Each Stop ends only its own programs.
    fs.writeFileSync(path.join(home, 'beat.js'), 'setTimeout(() => {}, 6000)');
    const other = Date.now();
    const code = exec(process.execPath, [path.join(home, 'beat.js')], { group: 'code', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    setTimeout(() => agent.cancel(), 500);
    await code;
    check('stopping the chat leaves Canvas code running', Date.now() - other > 4000 || Date.now() - other);
    const own = Date.now();
    const again = exec(process.execPath, [path.join(home, 'beat.js')], { group: 'code', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    setTimeout(() => stopAll('code'), 500);
    await again;
    check('the Canvas Stop ends it', Date.now() - own < 4000 || Date.now() - own);

    // Stop ends a command that is still running.
    fs.writeFileSync(path.join(home, 'wait.js'), 'setTimeout(() => {}, 40000)');
    await agent.set({ mode: 'full' });
    const started = Date.now();
    const waiting = call('run_command', { command: 'node wait.js' });
    setTimeout(() => agent.cancel(), 2500);
    await waiting;
    check('Stop ends a running command', Date.now() - started < 15000 || Date.now() - started);

    await agent.set({ mode: 'read' });
    fs.writeFileSync(path.join(root, 'elsewhere.txt'), 'outside the workspace');
    const quiet = asked.length;
    check('read only reads anywhere without asking', (await call('read_file', { path: path.join(root, 'elsewhere.txt') })).output === 'outside the workspace' && (await call('list_files', { path: root })).ok && asked.length === quiet);
    answer = false;
    await agent.set({ mode: 'review' });
    check('entering read only needs a yes', (await agent.set({ mode: 'read' })).mode === 'review');
    answer = true;
    await agent.set({ mode: 'read' });
    check('read only changes nothing', !(await call('write_file', { path: 'r.txt', content: 'x' })).ok && !(await call('run_command', { command: 'echo hi' })).ok && (await agent.list()).length === 4);
    await agent.set({ mode: 'off' });
    check('off means no tools', (await agent.list()).length === 0 && !(await call('read_file', { path: 'hello.txt' })).ok);
    // Opening a file that runs is asked about as what it is.
    const shownAs = [];
    const opener = createAgent({ file: path.join(root, 'opener.json'), home, backups: root, fetcher: null, openPath: async () => '', ask: async (details) => { shownAs.push(details); return true; } });
    for (const name of ['go.bat', 'notes.txt']) {
      fs.writeFileSync(path.join(home, name), 'x');
      await opener.call('open', { target: name });
    }
    check('opening a program is asked about as running it', shownAs[0].title === 'Run a program' && shownAs[0].risk.level === 'high' && shownAs[1].title === 'Open a file' && !shownAs[1].risk || shownAs);
    shownAs.length = 0;
    await opener.set({ servers: JSON.stringify({ mcpServers: { box: { command: 'node', args: ['--version'], env: { NODE_OPTIONS: '--no-warnings', API_KEY: 'hush' } } } }) });
    opener.close();
    check('a server is shown with its environment, without its keys', shownAs[0].text.includes('NODE_OPTIONS=--no-warnings') && shownAs[0].text.includes('API_KEY=(hidden)') && !shownAs[0].text.includes('hush') || shownAs);
    check('an environment that is not a list is refused', await opener.set({ servers: '{"box":{"command":"node","env":"A=1"}}' }).then(() => false, (error) => /"env"/.test(error.message)));
    // A settings file that cannot be read is set aside, not written over.
    fs.writeFileSync(path.join(root, 'broken.json'), '{"mode": "fu');
    createAgent({ file: path.join(root, 'broken.json'), home, backups: root, ask: async () => true });
    check('an unreadable settings file is kept aside', fs.readFileSync(path.join(root, 'broken.json.corrupt'), 'utf8') === '{"mode": "fu');
    check('local addresses cannot be fetched', ['http://localhost:47615', 'http://127.0.0.1', 'http://192.168.1.1', 'file:///etc/passwd', 'http://[::1]/'].every((url) => { try { publicUrl(url); return false; } catch { return true; } }));
    agent.close();

    // Search and reading, against a stand-in for the web.
    const page = (body, status = 200) => ({ ok: status < 400, status, url: '', headers: { get: () => 'text/html' }, text: async () => body });
    const agents = [];
    const story = `<html><title>Big news</title><nav>Menu Menu</nav><article><h1>Big news</h1><p>${'The important fact. '.repeat(40)}</p></article><footer>Footer junk</footer></html>`;
    const web = createAgent({
      file: path.join(root, 'web.json'), home, backups: root, ask: async () => true,
      fetcher: async (url, options) => {
        agents.push(options.headers['User-Agent']);
        if (url.includes('duckduckgo')) return page('<a class="result__a" href="https://blocked.example/a">Blocked</a><a class="result__snippet">s1</a><a class="result__a" href="https://news.example/story">Story</a><a class="result__snippet">s2</a>');
        if (url.includes('bing.com')) return page('<item><title>Story again</title><link>https://news.example/story</link><description>d</description></item>');
        return url.includes('blocked') ? page('no', 403) : page(story);
      }
    });
    const result = (await web.call('web_search', { query: 'x' })).output;
    check('search reads the article and lists each result once', /^Searched on \d{4}-\d\d-\d\d\./.test(result) && result.includes('\n\nARTICLE from https://news.example/story') && result.includes('The important fact') && result.split('https://news.example/story').length === 3 || result.slice(0, 300));
    // Accuracy: the engines are told the language and region, off-topic results
    // are dropped, and the passage that answers is kept with the page's date.
    const asked2 = [];
    const filler = '<p>Nothing to see in this long opening paragraph at all, only words.</p>'.repeat(80);
    const sharp = createAgent({
      file: path.join(root, 'sharp.json'), home, backups: root, ask: async () => true,
      fetcher: async (url) => {
        asked2.push(url);
        if (url.includes('duckduckgo')) return page('<a class="result__a" href="https://dict.example/won">Won meaning</a><a class="result__snippet">definition</a><a class="result__a" href="https://sport.example/cup">World Cup final score</a><a class="result__snippet">FIFA</a>');
        if (url.includes('bing.com')) return page('');
        return page(`<meta property="article:published_time" content="2026-07-19T10:00:00Z"><article><p data-x="a > b">The opening line of this report about football.</p>${filler}<p>The FIFA World Cup final score was 1-0 after extra time.</p></article>`);
      }
    });
    const reply = (await sharp.call('web_search', { query: 'who won the FIFA World Cup final score' })).output;
    check('search engines are told the language and region', asked2.some((u) => /[?&]kl=\w\w-\w\w/.test(u)) && asked2.some((u) => /mkt=\w\w-\w\w/.test(u)) || asked2);
    check('off-topic results are dropped', !reply.includes('dict.example') && reply.includes('sport.example/cup') || reply.slice(0, 600));
    check('the answering passage and the date are kept', reply.includes('final score was 1-0') && reply.includes('(dated 2026-07-19)') && !reply.includes('a > b') || reply.slice(0, 900));

    // Long command output keeps its end; letters outside English survive.
    fs.writeFileSync(path.join(home, 'long.js'), "for (let i = 1; i <= 3000; i++) console.log('line ' + i); console.log('héllo ✓ THE-END')");
    const long = (await sharp.call('run_command', { command: 'node long.js' })).output;
    check('long output keeps its start and end', /line 1\r?\n/.test(long) && long.includes('line 3000') && long.includes('héllo ✓ THE-END') && /left out/.test(long) && long.length < 8600 || long.slice(-300));
    // A shell kept waiting behaves like a new one: folder, exit code, letters.
    await sharp.list();
    await new Promise((r) => setTimeout(r, 1500));
    const where = await sharp.call('run_command', { command: 'node -e "console.log(process.cwd())"' });
    const failing = await sharp.call('run_command', { command: 'exit 3' });
    const missing = await sharp.call('run_command', { command: 'no-such-program-here' });
    const letters = await sharp.call('run_command', { command: 'echo héllo' });
    check('a waiting shell runs in the workspace and reports how it ended', where.output.startsWith('Exit code 0') && where.output.includes(path.basename(home))
      && failing.output.startsWith('Exit code 3') && !missing.output.startsWith('Exit code 0') && letters.output.includes('héllo') || [where.output, failing.output, missing.output, letters.output]);
    await sharp.call('write_file', { path: 'parts.txt', content: 'one ' });
    await sharp.call('write_file', { path: 'parts.txt', content: 'two', append: true });
    check('a file can be written in parts', fs.readFileSync(path.join(home, 'parts.txt'), 'utf8') === 'one two');

    check('menus and footers are left out', !/Menu Menu|Footer junk/.test((await web.call('web_fetch', { url: 'https://news.example/story' })).output));
    check('a refusing site is explained', /refuses automated readers \(HTTP 403\)/.test((await web.call('web_fetch', { url: 'https://blocked.example/a' })).output));
    check('pages are asked for as a browser', agents.every((a) => /Mozilla.*Chrome/.test(a) && !/Electron|OmniChat/.test(a)) || agents[0]);

    // Live web search; the network, not the app, decides this one on a bad day.
    const online = createAgent({ file: path.join(root, 'net.json'), home, backups: root, fetcher: (url, options) => net.fetch(url, options), ask: async () => true });
    const found = await online.call('web_search', { query: 'Electron framework latest release' });
    console.log(found.ok && /electron/i.test(found.output) ? 'PASS web search' : `SKIP web search: ${found.output.slice(0, 120)}`);
  } catch (error) {
    check(error.stack, false);
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  app.exit(failed ? 1 : 0);
});
