// Moves the player's three lines to the music. The computer's own sound is
// measured here, many times a second, and nothing of it is kept or sent.
const BANDS = [[40, 170], [300, 2200], [4500, 13000]]; // Hz: bass, voices, cymbals
const REST = 0.16;

const near = (from, to, dt, tau) => from + (to - from) * (1 - Math.exp(-dt / tau));

// Turns one spectrum (0-255 per step) into three heights from 0 to 1. Each line
// is judged against how loud and quiet its own part has been lately, so a soft
// song moves as much as a loud one.
export function createMeter() {
  const bands = BANDS.map(() => ({ low: 0, high: 0.2, level: 0 }));
  return (spectrum, rate, dt) => bands.map((band, i) => {
    const step = rate / 2 / spectrum.length;
    const from = Math.max(1, Math.round(BANDS[i][0] / step));
    const to = Math.min(spectrum.length, Math.max(from + 1, Math.round(BANDS[i][1] / step)));
    let sum = 0;
    for (let at = from; at < to; at += 1) sum += spectrum[at];
    const now = sum / (to - from) / 255;
    band.high = now > band.high ? now : near(band.high, now, dt, 5000);
    band.low = now < band.low ? now : near(band.low, now, dt, 2500);
    const reach = Math.max(0.12, band.high - band.low);
    const target = now < 0.02 ? 0 : Math.min(1, Math.max(0, (now - band.low) / reach)) ** 1.4;
    // Up at once with the beat, down a little slower, like a needle.
    band.level = near(band.level, target, dt, target > band.level ? 18 : 110);
    return band.level;
  });
}

// lines are the three elements; root gets the class "live" while they follow
// real sound. Without it the stylesheet's own gentle movement shows.
export function createBeat(root, lines, allow) {
  let heard = null; // { stream, context }
  let starting = false;
  let wanted = false;
  let given = 0; // starts that came to nothing
  let ending;

  function stop() {
    clearTimeout(ending);
    ending = undefined;
    root.classList.remove('live');
    lines.forEach((line) => { line.style.height = ''; line.style.scale = ''; });
    heard?.stream.getTracks().forEach((track) => track.stop());
    heard?.context.close();
    heard = null;
  }

  async function start() {
    if (heard || starting || given >= 3) return;
    starting = true;
    let stream;
    try {
      if (!await allow()) throw new Error('not allowed');
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      // A picture has to be asked for too; it is this page itself, and is dropped.
      stream.getVideoTracks().forEach((track) => track.stop());
      const [sound] = stream.getAudioTracks();
      if (!sound || sound.readyState !== 'live') throw new Error('no sound');
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      analyser.minDecibels = -85;
      analyser.maxDecibels = -12;
      context.createMediaStreamSource(new MediaStream([sound])).connect(analyser);
      heard = { stream, context };
      // Headphones plugged in, or permission taken away: try again shortly.
      sound.onended = () => {
        if (heard?.stream !== stream) return;
        stop();
        given += 1;
        setTimeout(() => { if (wanted) start(); }, 2000);
      };
      follow(heard, analyser);
    } catch (error) {
      given = 3; // refused or not possible here: not asked again until restart
      stream?.getTracks().forEach((track) => track.stop());
      console.info('The lines cannot follow the music:', error.message);
    } finally {
      starting = false;
    }
    if (!wanted) stop();
  }

  function follow(mine, analyser) {
    const spectrum = new Uint8Array(analyser.frequencyBinCount);
    const meter = createMeter();
    let last = performance.now();
    let sounded = 0;
    const frame = (now) => {
      if (heard !== mine) return;
      const dt = Math.min(100, Math.max(1, now - last));
      last = now;
      analyser.getByteFrequencyData(spectrum);
      if (spectrum.some((value) => value > 8)) {
        sounded = now;
        given = 0;
      }
      // Nothing to hear for a while, such as Spotify playing on a phone.
      const live = sounded && now - sounded < 4000;
      root.classList.toggle('live', !!live);
      meter(spectrum, mine.context.sampleRate, dt).forEach((level, i) => {
        // Real heights in whole screen pixels: stretched ones have soft ends.
        const full = lines[i].parentElement.clientHeight * devicePixelRatio;
        lines[i].style.scale = live ? '1' : '';
        lines[i].style.height = live ? `${Math.round(full * (REST + (1 - REST) * level)) / devicePixelRatio}px` : '';
      });
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  return {
    // Listens only while there is something to show, and lets go soon after.
    want(on) {
      wanted = on;
      if (on) {
        clearTimeout(ending);
        ending = undefined;
        start();
      } else if (heard && !ending) ending = setTimeout(stop, 1500);
    },
    retry() { given = 0; }
  };
}
