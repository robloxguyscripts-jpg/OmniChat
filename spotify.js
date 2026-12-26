'use strict';

// What the Spotify app on this computer is playing, and play, pause and skip.
// Windows asks the system's media controls, macOS asks Spotify by AppleScript.
// No Spotify sign-in is needed, and nothing goes over the network except on
// macOS, where Spotify gives the cover as a web address: that one picture is
// fetched from Spotify's image host for each song. Linux is not supported.
const { spawn, execFile } = require('node:child_process');

const ACTIONS = ['toggle', 'next', 'previous', 'seek'];
const BIGGEST = 3e6; // bytes of cover

// A PowerShell kept open while Spotify runs: one line in, one line of JSON out.
// Starting one for every look would take most of a second each time.
const WINDOWS = `
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-For($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $null = $task.Wait(3000); $task.Result }
$controls = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$details = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$streams = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
# PowerShell cannot see the members of a stream itself, so they are called by name.
$size = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime].GetProperty('Size')
$asStream = [IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsStream' -and $_.GetParameters().Count -eq 1 } | Select-Object -First 1
$sessions = Wait-For ($controls::RequestAsync()) $controls
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $answer = @{ running = [bool](Get-Process Spotify -ErrorAction SilentlyContinue) }
  try {
    $session = $sessions.GetSessions() | Where-Object { $_.SourceAppUserModelId -match 'Spotify' } | Select-Object -First 1
    if ($session) {
      if ($line -eq 'toggle') { $null = Wait-For ($session.TryTogglePlayPauseAsync()) ([bool]); Start-Sleep -Milliseconds 250 }
      elseif ($line -eq 'next') { $null = Wait-For ($session.TrySkipNextAsync()) ([bool]); Start-Sleep -Milliseconds 400 }
      elseif ($line -eq 'previous') { $null = Wait-For ($session.TrySkipPreviousAsync()) ([bool]); Start-Sleep -Milliseconds 400 }
      $time = $session.GetTimelineProperties()
      if ($line -like 'seek *') {
        $to = [Math]::Min([double]::Parse($line.Substring(5), [Globalization.CultureInfo]::InvariantCulture), $time.EndTime.TotalSeconds)
        $answer.sought = [bool](Wait-For ($session.TryChangePlaybackPositionAsync([long]($to * 10000000))) ([bool]))
        Start-Sleep -Milliseconds 250
        $time = $session.GetTimelineProperties()
      }
      $media = Wait-For ($session.TryGetMediaPropertiesAsync()) $details
      if ($line -eq 'cover' -and $media.Thumbnail) {
        $picture = Wait-For ($media.Thumbnail.OpenReadAsync()) $streams
        if ($size.GetValue($picture) -lt ${BIGGEST}) {
          $bytes = New-Object IO.MemoryStream
          $source = $asStream.Invoke($null, @($picture))
          $source.CopyTo($bytes)
          $source.Dispose()
          $answer.cover = [Convert]::ToBase64String($bytes.ToArray())
        }
      }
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
const MAC_COVER = 'tell application "Spotify" to return artwork url of current track';
const MAC_ACTIONS = { toggle: 'playpause', next: 'next track', previous: 'previous track' };

// "playing<tab>title<tab>artist<tab>length in ms<tab>seconds in"
function parseMac(text) {
  const [status, title, artist, duration, position] = String(text).trim().split('\t');
  if (!title) return { running: true };
  const number = (value) => Number(String(value).replace(',', '.')) || 0;
  return { running: true, playing: status === 'playing', title, artist: artist || '', duration: number(duration) / 1000, position: number(position) };
}

// A picture as a data address, or nothing if it is not one. The kind is read
// from the bytes, not from what the sender says.
function picture(bytes) {
  const kind = bytes.length > BIGGEST ? '' : bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpeg'
    : bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'png'
      : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : '';
  return kind ? `data:image/${kind};base64,${bytes.toString('base64')}` : '';
}

// Only from Spotify's own image host, and only over https.
async function download(address, get) {
  let url;
  try { url = new URL(String(address).trim()); } catch { return ''; }
  if (url.protocol !== 'https:' || !/(^|\.)scdn\.co$/.test(url.hostname)) return '';
  try {
    const response = await get(url.href, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok || Number(response.headers.get('content-length')) > BIGGEST) return '';
    return picture(Buffer.from(await response.arrayBuffer()));
  } catch {
    return '';
  }
}

const run = (file, args) => new Promise((resolve) => {
  // The first time, macOS asks the user whether OmniChat may control Spotify.
  execFile(file, args, { timeout: 60000, windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout));
});

function createSpotify({ platform = process.platform, exec = run, start = spawn, get = fetch } = {}) {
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

  // Asking a closed app anything would open it, so look for it first.
  const macOpen = async () => !!(await exec('/usr/bin/pgrep', ['-x', 'Spotify'])).trim();
  const script = (text) => exec('/usr/bin/osascript', ['-e', text]);

  async function mac(action) {
    if (!await macOpen()) return { running: false };
    const [name, seconds] = (action || '').split(' ');
    let sought;
    if (name === 'seek') {
      const { duration } = parseMac(await script(MAC_STATE));
      sought = !!duration && (await script(`tell application "Spotify" to set player position to ${Math.floor(Math.min(Number(seconds), duration))}\nreturn "done"`)).includes('done');
    } else if (name) await script(`tell application "Spotify" to ${MAC_ACTIONS[name]}`);
    return { ...parseMac(await script(MAC_STATE)), ...(sought === undefined ? {} : { sought }) };
  }

  // Only known words and one plain number ever reach PowerShell or AppleScript.
  function wanted(action, seconds) {
    if (!ACTIONS.includes(action)) return undefined;
    if (action !== 'seek') return action;
    return typeof seconds === 'number' && Number.isFinite(seconds) ? `seek ${Math.min(Math.max(0, seconds), 86400).toFixed(1)}` : undefined;
  }

  const look = async (action, seconds) => (supported
    ? { supported, ...await (platform === 'win32' ? windows : mac)(wanted(action, seconds)) }
    : { supported, running: false });

  // The cover of the current song. Asked for once a song, not at every look.
  async function cover() {
    if (platform === 'win32') return picture(Buffer.from((await windows('cover')).cover || '', 'base64'));
    if (platform === 'darwin' && await macOpen()) return download(await script(MAC_COVER), get);
    return '';
  }

  return { state: () => look(), control: look, cover, stop };
}

module.exports = { createSpotify, parseMac, MAC_SCRIPTS: [MAC_STATE, MAC_COVER, 'tell application "Spotify" to set player position to 5', ...Object.values(MAC_ACTIONS).map((action) => `tell application "Spotify" to ${action}`)] };
