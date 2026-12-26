'use strict';

// What the Spotify app on this computer is playing, and play, pause and skip.
// Windows asks the system's media controls, macOS asks Spotify by AppleScript.
// Nothing goes over the network and no Spotify sign-in is needed. Linux is not
// supported.
const { spawn, execFile } = require('node:child_process');

const ACTIONS = ['toggle', 'next', 'previous'];

// A PowerShell kept open while Spotify runs: one line in, one line of JSON out.
// Starting one for every look would take most of a second each time.
const WINDOWS = `
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-For($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $null = $task.Wait(3000); $task.Result }
$controls = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$details = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$sessions = Wait-For ($controls::RequestAsync()) $controls
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $answer = @{ running = [bool](Get-Process Spotify -ErrorAction SilentlyContinue) }
  try {
    $session = $sessions.GetSessions() | Where-Object { $_.SourceAppUserModelId -match 'Spotify' } | Select-Object -First 1
    if ($session) {
      if ($line -eq 'toggle') { $null = Wait-For ($session.TryTogglePlayPauseAsync()) ([bool]); Start-Sleep -Milliseconds 250 }
      elseif ($line -eq 'next') { $null = Wait-For ($session.TrySkipNextAsync()) ([bool]); Start-Sleep -Milliseconds 400 }
      elseif ($line -eq 'previous') { $null = Wait-For ($session.TrySkipPreviousAsync()) ([bool]); Start-Sleep -Milliseconds 400 }
      $media = Wait-For ($session.TryGetMediaPropertiesAsync()) $details
      $time = $session.GetTimelineProperties()
      $answer.playing = [string]$session.GetPlaybackInfo().PlaybackStatus -eq 'Playing'
      $answer.title = $media.Title
      $answer.artist = $media.Artist
      $at = $time.Position.TotalSeconds
      if ($answer.playing) { $at += ([DateTimeOffset]::Now - $time.LastUpdatedTime).TotalSeconds }
      $answer.duration = $time.EndTime.TotalSeconds
      $answer.position = [Math]::Max(0, [Math]::Min($at, $answer.duration))
    }
  } catch {}
  [Console]::Out.WriteLine((ConvertTo-Json $answer -Compress))
}`;

const MAC_STATE = `tell application "Spotify"
  if (player state as string) is "stopped" then return ""
  set gap to character id 9
  return (player state as string) & gap & (name of current track) & gap & (artist of current track) & gap & (duration of current track) & gap & (player position)
end tell`;
const MAC_ACTIONS = { toggle: 'playpause', next: 'next track', previous: 'previous track' };

// "playing<tab>title<tab>artist<tab>length in ms<tab>seconds in"
function parseMac(text) {
  const [status, title, artist, duration, position] = String(text).trim().split('\t');
  if (!title) return { running: true };
  const number = (value) => Number(String(value).replace(',', '.')) || 0;
  return { running: true, playing: status === 'playing', title, artist: artist || '', duration: number(duration) / 1000, position: number(position) };
}

const run = (file, args) => new Promise((resolve) => {
  // The first time, macOS asks the user whether OmniChat may control Spotify.
  execFile(file, args, { timeout: 60000, windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout));
});

function createSpotify({ platform = process.platform, exec = run, start = spawn } = {}) {
  const supported = platform === 'win32' || platform === 'darwin';
  const waiting = [];
  let helper = null;

  function stop() {
    helper?.kill();
    helper = null;
    waiting.splice(0).forEach((done) => done(null));
  }

  function open() {
    const child = start('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const at = line.indexOf('{');
        if (at < 0) continue;
        try { waiting.shift()?.(JSON.parse(line.slice(at))); } catch { /* not an answer */ }
      }
    });
    const lost = () => { if (helper === child) stop(); };
    child.on('error', lost);
    child.on('exit', lost);
    child.stdin.on('error', () => {});
    helper = child;
  }

  const ask = (line) => new Promise((resolve) => {
    if (!helper) open();
    // A helper that stops answering is replaced at the next look.
    const timer = setTimeout(stop, 10000);
    waiting.push((answer) => { clearTimeout(timer); resolve(answer); });
    helper.stdin.write(`${line}\n`);
  });

  async function windows(action) {
    // The helper is only started once Spotify is there.
    if (!helper && !/Spotify\.exe/i.test(await exec('tasklist.exe', ['/fi', 'imagename eq Spotify.exe', '/nh']))) return { running: false };
    const answer = await ask(action || 'get');
    if (answer && !answer.running) stop();
    return answer || { running: false };
  }

  async function mac(action) {
    // Asking a closed app anything would open it, so look for it first.
    if (!(await exec('/usr/bin/pgrep', ['-x', 'Spotify'])).trim()) return { running: false };
    if (action) await exec('/usr/bin/osascript', ['-e', `tell application "Spotify" to ${MAC_ACTIONS[action]}`]);
    return parseMac(await exec('/usr/bin/osascript', ['-e', MAC_STATE]));
  }

  const look = async (action) => (supported
    ? { supported, ...await (platform === 'win32' ? windows : mac)(ACTIONS.includes(action) ? action : undefined) }
    : { supported, running: false });

  return { state: () => look(), control: look, stop };
}

module.exports = { createSpotify, parseMac };
