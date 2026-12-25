'use strict';

// The text highlighted in whatever app is in front. Linux keeps it ready to
// read. Windows and macOS have to copy it, so the clipboard is put back after.
const { execFile } = require('node:child_process');

// Ctrl+Insert copies, and unlike Ctrl+C it never interrupts a terminal. It
// waits for Alt and Shift from the hotkey to be let go.
const WINDOWS = `Add-Type -Name K -Namespace O -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e); [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);'
for ($i = 0; $i -lt 100 -and (([O.K]::GetAsyncKeyState(0x10) -band 0x8000) -or ([O.K]::GetAsyncKeyState(0x12) -band 0x8000)); $i++) { Start-Sleep -Milliseconds 20 }
$n = [System.UIntPtr]::Zero
[O.K]::keybd_event(0x11, 0, 0, $n); [O.K]::keybd_event(0x2D, 0, 1, $n); [O.K]::keybd_event(0x2D, 0, 3, $n); [O.K]::keybd_event(0x11, 0, 2, $n)`;

function press(platform) {
  const [command, args] = platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS, 'utf16le').toString('base64')]]
    : ['/usr/bin/osascript', ['-e', 'delay 0.35', '-e', 'tell application "System Events" to keystroke "c" using command down']];
  return new Promise((resolve) => execFile(command, args, { windowsHide: true, timeout: 8000 }, () => resolve()));
}

const MAX = 20000;

async function capture({ clipboard, platform, copy = press }) {
  if (platform === 'linux') return clipboard.readText('selection').trim().slice(0, MAX);
  // Copied files and the like cannot be put back, so they are left alone.
  const formats = clipboard.availableFormats();
  if (formats.includes('text/uri-list') || (formats.length && !formats.some((f) => /^(text|image)\//.test(f)))) return '';
  const image = clipboard.readImage();
  const saved = { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF(), ...(image.isEmpty() ? {} : { image }) };
  clipboard.clear();
  try {
    await copy(platform);
    for (let i = 0; i < 20 && !clipboard.readText(); i += 1) await new Promise((r) => setTimeout(r, 50));
    return clipboard.readText().trim().slice(0, MAX);
  } finally {
    clipboard.clear();
    if (saved.text || saved.html || saved.rtf || saved.image) clipboard.write(saved);
  }
}

module.exports = { capture };
