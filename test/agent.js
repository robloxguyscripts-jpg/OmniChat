'use strict';

// Tools and permissions, in a throwaway folder: real files, a real command, a
// small MCP server, and every refusal that keeps them safe.
const { app, net } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// ROOT tests the copy inside a packaged or installed app.
const { createAgent, wipesDrive, risk, deleteRisk, publicUrl } = require(process.env.ROOT ? path.join(path.resolve(process.env.ROOT), 'agent.js') : '../agent');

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
    check('a replaced file is backed up', fs.readdirSync(path.join(root, 'backups')).length === 1);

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
    check('lists tools from an MCP server', (await agent.list()).some((t) => t.name === 'calc__add'));
    check('calls an MCP tool', (await call('calc__add', { a: 2, b: 3 })).output === '5');
    answer = false;
    check('an MCP delete tool asks, marked high risk', !(await call('calc__delete_all', {})).ok && seen.risk.level === 'high');
    answer = true;

    await agent.set({ mode: 'read' });
    check('read only changes nothing', !(await call('write_file', { path: 'r.txt', content: 'x' })).ok && !(await call('run_command', { command: 'echo hi' })).ok && (await agent.list()).length === 4);
    await agent.set({ mode: 'off' });
    check('off means no tools', (await agent.list()).length === 0 && !(await call('read_file', { path: 'hello.txt' })).ok);
    check('local addresses cannot be fetched', ['http://localhost:47615', 'http://127.0.0.1', 'http://192.168.1.1', 'file:///etc/passwd', 'http://[::1]/'].every((url) => { try { publicUrl(url); return false; } catch { return true; } }));
    agent.close();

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
