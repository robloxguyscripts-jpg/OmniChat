// The small player at the foot of the sidebar, shown while Spotify is open on
// this computer. Windows and macOS only.
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function initSpotify(prefs) {
  const api = window.omni?.spotify;
  const foot = document.querySelector('.sidebar-foot');
  if (!api || !foot || window.omni.platform === 'linux') return;

  const card = document.createElement('section');
  card.className = 'spotify';
  card.inert = true;
  card.setAttribute('aria-label', 'Spotify');
  card.innerHTML = `<div class="spotify-clip"><div class="spotify-card">
    <div class="spotify-top"><i class="ph-fill ph-spotify-logo"></i><div class="spotify-text"><b></b><span></span></div><em aria-hidden="true"><s></s><s></s><s></s></em></div>
    <div class="spotify-line"><s></s></div>
    <div class="spotify-row"><small></small>
      <button type="button" class="icon-btn" data-spotify="previous" title="Previous"><i class="ph-fill ph-skip-back"></i></button>
      <button type="button" class="icon-btn" data-spotify="toggle" title="Play"><i class="ph-fill ph-play"></i></button>
      <button type="button" class="icon-btn" data-spotify="next" title="Next"><i class="ph-fill ph-skip-forward"></i></button>
      <small></small></div>
  </div></div>`;
  foot.before(card);

  const [title, artist] = card.querySelectorAll('.spotify-text > *');
  const toggle = card.querySelector('[data-spotify="toggle"]');
  const fill = card.querySelector('.spotify-line s');
  const [at, length] = card.querySelectorAll('small');
  let timer;
  let latest = 0;

  function show(state) {
    const open = !!state?.running;
    card.classList.toggle('open', open);
    card.inert = !open;
    if (!open) return;
    const track = state.title || 'Spotify is open';
    const by = state.title ? state.artist || '' : 'Play something to see it here';
    if (title.textContent !== track || artist.textContent !== by) {
      title.textContent = track;
      artist.textContent = by;
      title.parentElement.title = state.title ? `${track} · ${by}` : '';
      // Starts the slide-in again for the new track.
      title.parentElement.classList.remove('change');
      void title.offsetWidth;
      title.parentElement.classList.add('change');
    }
    card.classList.toggle('playing', !!state.playing);
    card.classList.toggle('idle', !state.title);
    toggle.title = state.playing ? 'Pause' : 'Play';
    toggle.firstElementChild.className = `ph-fill ph-${state.playing ? 'pause' : 'play'}`;
    fill.style.scale = `${state.duration ? Math.min(1, state.position / state.duration) : 0} 1`;
    at.textContent = state.duration ? clock(state.position) : '';
    length.textContent = state.duration ? clock(state.duration) : '';
  }

  // Looks often while the player is showing, seldom while Spotify is closed.
  async function look(action) {
    clearTimeout(timer);
    const turn = latest += 1;
    let state = null;
    if (prefs.spotify) state = await (action ? api.control(action) : api.state()).catch(() => null);
    if (turn !== latest) return; // a later press has the newer answer
    show(prefs.spotify ? state : null);
    if (prefs.spotify) timer = setTimeout(look, state?.running ? 1500 : 6000);
  }

  card.addEventListener('click', (event) => {
    const button = event.target.closest('[data-spotify]');
    if (button) look(button.dataset.spotify);
  });
  // The switch in the toolbox saves itself first.
  document.addEventListener('change', (event) => {
    if (event.target.matches('[data-pref="spotify"]')) setTimeout(look);
  });
  look();
}
