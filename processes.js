'use strict';

// Commands the app started, with their output kept short and a way to end them.
const { spawn } = require('node:child_process');

// The most output kept from one command.
const LIMIT = 8000;

// Commands still running, so that Stop can end them and what they started.
// Each is remembered with who started it, so one Stop does not end the other's.
const running = new Map();
function end(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

function exec(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    // Its own process group on macOS and Linux, so the whole tree can be ended.
    const { timeout = 60000, group = 'agent', onData, onSpawn, ...rest } = options;
    const child = options.child || spawn(command, args, { windowsHide: true, detached: process.platform !== 'win32', ...rest });
    running.set(child, group);
    // The start and the latest end of the output are both kept.
    let head = '';
    let tail = '';
    let total = 0;
    const add = (chunk) => {
      const text = String(chunk);
      total += text.length;
      const room = LIMIT - head.length;
      head += text.slice(0, room);
      if (text.length > room) tail = (tail + text.slice(room)).slice(-LIMIT);
      onData?.(text);
    };
    const collected = () => {
      const lost = total - head.length - tail.length;
      return `${head}${lost > 0 ? `\n[... ${lost} characters left out ...]\n` : ''}${tail}`;
    };
    child.stdout?.setEncoding('utf8').on('data', add);
    child.stderr?.setEncoding('utf8').on('data', add);
    child.stdin?.on('error', () => {}); // the program may end before reading
    onSpawn?.(child);
    const limit = timeout || 60000;
    const timer = setTimeout(() => { end(child); add(`\n[stopped after ${limit / 1000} seconds]`); }, limit);
    child.once('error', (error) => { clearTimeout(timer); running.delete(child); reject(error); });
    // Done as soon as the output is closed. Something the command left running
    // can hold it open, so the end of the command itself is enough shortly after.
    const finish = (code) => { clearTimeout(timer); running.delete(child); resolve({ code, output: collected() }); };
    child.once('close', finish);
    child.once('exit', (code) => setTimeout(finish, 100, code));
  });
}

const stopAll = (group) => running.forEach((owner, child) => { if (!group || owner === group) end(child); });

module.exports = { LIMIT, exec, stopAll };
