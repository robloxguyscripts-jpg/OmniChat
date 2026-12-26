'use strict';

// Runs a small program in each language. With OMNI_DOWNLOADS=1 nothing already
// installed is used: each tool is downloaded, checked and run from a temp folder.
const { app, net } = require('electron');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
const { createRunner } = require(path.join(root, 'runner'));

const PROGRAMS = {
  python: 'print("hello", 6 * 7)',
  c: '#include <stdio.h>\nint main(void) { printf("hello %d\\n", 6 * 7); return 0; }',
  cpp: '#include <iostream>\n#include <vector>\nint main() { std::vector<int> v{6, 7}; std::cout << "hello " << v[0] * v[1] << std::endl; }',
  java: 'public class Main { public static void main(String[] a) { System.out.println("hello " + 6 * 7); } }'
};

let failed = false;
const check = (name, value) => {
  if (value !== true) failed = true;
  console.log(value === true ? 'PASS' : 'FAIL', name, value === true ? '' : JSON.stringify(value));
};

app.whenReady().then(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-runner-'));
  const downloads = process.env.OMNI_DOWNLOADS === '1';
  // GitHub's machines share an address, so their listing requests carry a token.
  const fetcher = (url, options) => net.fetch(url, process.env.GH_TOKEN && url.startsWith('https://api.github.com/')
    ? { ...options, headers: { ...options.headers, Authorization: `Bearer ${process.env.GH_TOKEN}` } }
    : options);
  const runner = createRunner({ dir: path.join(temp, 'toolchains'), system: !downloads, fetcher });
  try {
    check('other languages are refused', (await runner.status('rust')).supported === false);
    // Python packed with the app is unpacked on first use, with nothing fetched.
    const packed = path.join(temp, 'packed');
    const inside = path.join(temp, 'made', 'python', process.platform === 'win32' ? '' : 'bin');
    fs.mkdirSync(inside, { recursive: true });
    fs.mkdirSync(packed);
    fs.writeFileSync(path.join(inside, process.platform === 'win32' ? 'python.exe' : 'python3'), 'stand-in');
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    require('node:child_process').execFileSync(tar, ['-czf', path.join(packed, 'python.tar.gz'), '-C', path.join(temp, 'made'), 'python']);
    const fresh = createRunner({ dir: path.join(temp, 'from-app'), system: false, bundled: packed, fetcher: () => { throw new Error('nothing should be fetched'); } });
    check('Python packed with the app needs no download', !(await fresh.status('python')).missing);
    // In a build, the real one is unpacked and run.
    if (process.env.BUNDLED) {
      const real = createRunner({ dir: path.join(temp, 'real'), system: false, bundled: path.resolve(process.env.BUNDLED), fetcher });
      const out = await real.run('python', 'print(6*7)');
      check('the Python in this build runs', out.ok && out.output.includes('42') || out.output.slice(0, 500));
    }
    for (const [lang, code] of Object.entries(PROGRAMS)) {
      const state = await runner.status(lang);
      if (state.missing && !downloads) {
        console.log('SKIP', `${lang}: not installed here`);
        continue;
      }
      if (state.missing) {
        const started = Date.now();
        await runner.download(lang);
        check(`${lang}: downloaded and verified in ${Math.round((Date.now() - started) / 1000)}s`, !(await runner.status(lang)).missing);
      }
      const result = await runner.run(lang, code);
      check(`${lang}: runs`, result.ok && result.output.includes('hello 42') || result.output.slice(0, 500));
      // The script for its own window is really run, with a bare PATH, since the
      // window may not have the one the app has.
      const { script, output } = await runner.external(lang, code);
      const windows = process.platform === 'win32';
      const bare = windows ? { ...process.env, Path: undefined, PATH: path.join(process.env.SystemRoot, 'System32') } : { ...process.env, PATH: '/usr/bin:/bin' };
      if (windows) delete bare.Path;
      const shown = script ? spawnSync(windows ? 'cmd.exe' : '/bin/sh', windows ? ['/d', '/c', script] : [script], { env: bare, input: '\n', encoding: 'utf8', timeout: 60000 }) : { stdout: output, stderr: '' };
      check(`${lang}: runs in its own window`, shown.stdout.includes('hello 42') && !/unknown option|not recognized|not found/i.test(shown.stdout + shown.stderr) || [shown.stdout, shown.stderr, script && fs.readFileSync(script, 'utf8')]);
    }
    // Typed input, with the question shown before the program waits for it.
    const INPUT = {
      python: 'name = input("who? ")\nprint("hi", name)',
      c: '#include <stdio.h>\nint main(void) { char name[32]; printf("who? "); if (scanf("%31s", name) == 1) printf("hi %s\\n", name); return 0; }',
      cpp: '#include <iostream>\n#include <string>\nint main() { std::string name; std::cout << "who? "; std::cin >> name; std::cout << "hi " << name << std::endl; }',
      java: 'public class Greet { public static void main(String[] a) { System.out.print("who? "); System.out.println("hi " + new java.util.Scanner(System.in).nextLine()); } }'
    };
    for (const [lang, code] of Object.entries(INPUT)) {
      if ((await runner.status(lang)).missing) continue;
      let seen = '';
      let answered = false;
      const result = await runner.run(lang, code, { onData: (text) => {
        seen += text;
        if (!answered && seen.includes('who?')) { answered = true; runner.input('Ada\n'); }
      } });
      check(`${lang}: asks, takes typed input`, (answered && result.ok && result.output.includes('hi Ada')) || result.output.slice(0, 500));
    }
    // A library that is not here is named, in the app and before a window opens.
    if (!(await runner.status('cpp')).missing) {
      const sfml = await runner.external('cpp', '#include <SFML/Graphics.hpp>\nint main() {}');
      check('a missing C++ library is explained', !sfml.ok && sfml.library === 'SFML' && /does not come with C\+\+/.test(sfml.output) || sfml);
    }
    if (!(await runner.status('python')).missing) {
      const absent = await runner.external('python', 'import os\ntry:\n    import nope_a\nexcept ImportError:\n    pass\nimport nope_b.sub');
      check('a missing Python library is explained', !absent.ok && absent.library === 'nope_b' || absent);
      const inApp = await runner.run('python', 'import nope_b');
      check('and in the Canvas too', inApp.library === 'nope_b' && /ModuleNotFoundError/.test(inApp.output) || inApp);
    }
    if (process.platform === 'win32' && !(await runner.status('c')).missing) {
      const drawn = await runner.run('c', '#include <windows.h>\n#include <stdio.h>\nint main(void) { HDC dc = GetDC(NULL); HPEN pen = CreatePen(PS_SOLID, 1, 0); printf("pen %d", pen != NULL); DeleteObject(pen); ReleaseDC(NULL, dc); return 0; }');
      check('Windows drawing links without extra settings', drawn.ok && drawn.output.includes('pen 1') || drawn.output);
    }
    const broken = await runner.run('python', 'print(');
    check('errors are shown', !broken.ok && /SyntaxError/.test(broken.output) || broken.output.slice(0, 300));
    if ((await runner.status('python')).supported && !(await runner.status('python')).missing) {
      const file = path.join(temp, 'beside.py');
      fs.writeFileSync(file, 'print(1)');
      const opened = await runner.external('python', '', file);
      const script = fs.readFileSync(opened.script, 'utf8');
      check('no launcher option is left in the script', !/-3\b/.test(script.replace(/[\w.]*-3[\w.]*[\\/]/g, '')) || script);
      check('a python file is run where it is, by the full path', opened.ok && script.includes(temp) && script.includes('beside.py') && (process.platform !== 'win32' || /^"[A-Za-z]:/m.test(script)) || script);
    }
  } catch (error) {
    check(error.message, false);
  }
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch { /* still held */ }
  app.exit(failed ? 1 : 0);
});
