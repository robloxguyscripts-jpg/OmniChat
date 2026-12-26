// The small player at the foot of the sidebar, shown while Spotify is open on
// this computer. Windows and macOS only.
import { createBeat } from './beat.js';

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const STEP = 10; // seconds, for the arrow keys and the two quiet buttons

export function initSpotify(prefs) {
  const api = window.omni?.spotify;
  const foot = document.querySelector('.sidebar-foot');
  if (!api || !foot || window.omni.platform === 'linux') return;

  const card = document.createElement('section');
  card.className = 'spotify';
  card.inert = true;
  card.setAttribute('aria-label', 'Spotify');
  // The 10 second buttons share a place with the times, and show on hover.
  card.innerHTML = `<div class="spotify-clip"><div class="spotify-card">
    <div class="spotify-top"><div class="spotify-cover"><i class="ph-fill ph-spotify-logo"></i></div><div class="spotify-text"><b></b><span></span></div><em aria-hidden="true"><s></s><s></s><s></s></em></div>
    <div class="spotify-line"><s></s><input type="range" min="0" max="1" step="1" value="0" aria-label="Position in the song"></div>
    <div class="spotify-row"><div class="spotify-side"><small></small><button type="button" class="icon-btn" data-step="-${STEP}" title="Back ${STEP} seconds"><i class="ph ph-rewind"></i></button></div>
      <button type="button" class="icon-btn" data-spotify="previous" title="Previous"><i class="ph-fill ph-skip-back"></i></button>
      <button type="button" class="icon-btn" data-spotify="toggle" title="Play"><i class="ph-fill ph-play"></i></button>
      <button type="button" class="icon-btn" data-spotify="next" title="Next"><i class="ph-fill ph-skip-forward"></i></button>
      <div class="spotify-side"><small></small><button type="button" class="icon-btn" data-step="${STEP}" title="Forward ${STEP} seconds"><i class="ph ph-fast-forward"></i></button></div></div>
  </div></div>`;
  foot.before(card);

  const cover = card.querySelector('.spotify-cover');
  const [title, artist] = card.querySelectorAll('.spotify-text > *');
  const toggle = card.querySelector('[data-spotify="toggle"]');
  const line = card.querySelector('.spotify-line');
  const bar = line.querySelector('input');
  const [at, length] = card.querySelectorAll('small');
  // Whole screen pixels, so the three lines are equally wide at every scale.
  const sharpen = () => {
    const whole = (size) => `${Math.max(1, Math.round(size * devicePixelRatio)) / devicePixelRatio}px`;
    card.style.setProperty('--hair', whole(3));
    card.style.setProperty('--space', whole(2.5));
    card.style.setProperty('--tall', whole(20));
  };
  sharpen();
  window.addEventListener('resize', sharpen);
  const beat = createBeat(card, [...card.querySelectorAll('em s')], () => api.listen());
  let playing = false;
  const listen = () => beat.want(playing && prefs.spotify && prefs.spotifyBeat && !document.hidden
    && !prefs.reduceMotion && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  let timer;
  let latest = 0;
  let song = null;
  let position = 0;
  let dragging = false;
  let held = null; // a jump Spotify accepted but may not report yet

  function place(seconds, duration) {
    // A jump moves quickly; playing on glides from one look to the next.
    line.classList.toggle('jump', dragging || Math.abs(seconds - position) > 4);
    position = seconds;
    line.firstElementChild.style.scale = `${duration ? Math.min(1, seconds / duration) : 0} 1`;
    at.textContent = duration ? clock(seconds) : '';
    bar.value = seconds;
    bar.setAttribute('aria-valuetext', clock(seconds));
  }

  function picture(address) {
    const old = [...cover.querySelectorAll('img')];
    if (old.at(-1)?.src === address) return;
    const clear = () => old.forEach((img) => {
      img.classList.remove('in');
      setTimeout(() => img.remove(), 600);
    });
    if (!address) return clear();
    const next = document.createElement('img');
    next.alt = '';
    next.draggable = false;
    next.onload = () => {
      requestAnimationFrame(() => next.classList.add('in'));
      setTimeout(() => old.forEach((img) => img.remove()), 600);
    };
    next.onerror = () => { next.remove(); clear(); };
    next.src = address;
    cover.append(next);
  }

  // The picture can arrive a moment after the name, so it is asked for twice.
  async function loadCover(mine) {
    for (const wait of [0, 1800]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (song !== mine) return;
      const address = await api.cover().catch(() => '');
      if (song !== mine) return;
      if (address || wait) picture(address);
    }
  }

  function show(state) {
    const open = !!state?.running;
    card.classList.toggle('open', open);
    card.inert = !open;
    playing = open && !!state.playing;
    listen();
    if (!open) return;
    const name = state.title || 'Spotify is open';
    const by = state.title ? state.artist || '' : 'Play something to see it here';
    const now = `${name}\n${by}`;
    if (song !== now) {
      song = now;
      held = null;
      title.textContent = name;
      artist.textContent = by;
      title.parentElement.title = state.title ? `${name} · ${by}` : '';
      // Starts the slide-in again for the new song.
      title.parentElement.classList.remove('change');
      void title.offsetWidth;
      title.parentElement.classList.add('change');
      if (state.title) loadCover(now);
      else picture('');
    }
    card.classList.toggle('playing', !!state.playing);
    card.classList.toggle('idle', !state.title);
    toggle.title = state.playing ? 'Pause' : 'Play';
    toggle.firstElementChild.className = `ph-fill ph-${state.playing ? 'pause' : 'play'}`;
    const duration = state.duration || 0;
    length.textContent = duration ? clock(duration) : '';
    bar.max = Math.max(1, Math.floor(duration));
    bar.disabled = !duration;
    if (dragging) return;
    let seconds = state.position || 0;
    if (held) {
      const due = held.seconds + (state.playing ? (Date.now() - held.since) / 1000 : 0);
      if (Math.abs(seconds - due) < 3 || Date.now() - held.since > 5000) held = null;
      else seconds = Math.min(due, duration);
    }
    place(seconds, duration);
  }

  // Looks often while the player is showing, seldom while Spotify is closed.
  async function look(action, seconds) {
    clearTimeout(timer);
    const turn = latest += 1;
    let state = null;
    if (prefs.spotify) state = await (action ? api.control(action, seconds) : api.state()).catch(() => null);
    if (turn !== latest) return; // a later press has the newer answer
    // Refused, the bar goes back to where the song really is.
    if (action === 'seek') held = state?.sought ? { seconds, since: Date.now() } : null;
    show(prefs.spotify ? state : null);
    if (prefs.spotify) timer = setTimeout(look, state?.running ? 1500 : 6000);
  }

  let settle;
  function step(by) {
    dragging = true;
    place(Math.min(Math.max(0, position + by), Number(bar.max)), Number(bar.max));
    clearTimeout(settle);
    // Several presses in a row become one jump.
    settle = setTimeout(jump, 250);
  }
  function jump() {
    clearTimeout(settle);
    dragging = false;
    look('seek', position);
  }

  bar.addEventListener('input', () => { dragging = true; place(Number(bar.value), Number(bar.max)); });
  bar.addEventListener('change', jump);
  bar.addEventListener('keydown', (event) => {
    const by = { ArrowLeft: -STEP, ArrowDown: -STEP, ArrowRight: STEP, ArrowUp: STEP }[event.key];
    if (!by) return;
    event.preventDefault();
    step(by);
  });
  card.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (button?.dataset.spotify) look(button.dataset.spotify);
    if (button?.dataset.step) step(Number(button.dataset.step));
  });
  // The switch in the toolbox saves itself first.
  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-pref="spotify"]')) setTimeout(look);
    if (event.target.matches('[data-pref="spotifyBeat"]')) setTimeout(() => { beat.retry(); listen(); });
  });
  document.addEventListener('visibilitychange', listen);
  look();
}
