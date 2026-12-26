// Voice to text: record, then transcribe with Puter. The browser's Web Speech
// API is not used, because Electron has no speech service behind it.
let session = null;

export function initVoice({ button, bars, onText, toast, device }) {
  async function start() {
    let media;
    try {
      const chosen = device();
      media = await navigator.mediaDevices.getUserMedia({ audio: chosen ? { deviceId: { ideal: chosen } } : true });
    } catch {
      return toast('Microphone unavailable. Allow it in your system privacy settings.');
    }

    const current = session = { media, chunks: [], peak: 0 };
    current.recorder = new MediaRecorder(media);
    current.recorder.ondataavailable = (event) => current.chunks.push(event.data);
    current.recorder.start();

    current.audio = new AudioContext();
    await current.audio.resume();
    const analyser = current.audio.createAnalyser();
    analyser.fftSize = 2048;
    current.audio.createMediaStreamSource(media).connect(analyser);
    const wave = new Uint8Array(analyser.fftSize);
    const levels = new Uint8Array(analyser.frequencyBinCount);
    // A timer, not animation frames: those pause when the window is hidden.
    const sample = () => {
      analyser.getByteTimeDomainData(wave);
      for (const value of wave) current.peak = Math.max(current.peak, Math.abs(value - 128));
      analyser.getByteFrequencyData(levels);
      [...bars.children].forEach((bar, i) => {
        bar.style.transform = `scaleY(${0.15 + (levels[i * 6 + 2] / 255) * 0.85})`;
      });
    };
    current.timer = setInterval(sample, 50);

    button.classList.add('recording');
    bars.classList.add('live');
    toast('Listening. Click the mic again when you are done.');
  }

  async function stop() {
    const current = session;
    session = null;
    button.classList.remove('recording');
    bars.classList.remove('live');
    clearInterval(current.timer);
    const name = current.media.getAudioTracks()[0]?.label || 'the microphone';
    const stopped = new Promise((resolve) => { current.recorder.onstop = resolve; });
    current.recorder.stop();
    await stopped;
    current.media.getTracks().forEach((track) => track.stop());
    current.audio.close();

    // Say which microphone was silent, so another one can be picked.
    if (current.peak <= 2) return toast(`No sound from ${name}. Unmute it, or pick another in Toolbox, App.`);

    button.disabled = true;
    toast('Transcribing…');
    try {
      if (!window.puter?.ai?.speech2txt) throw new Error('Puter.js is not loaded');
      const result = await window.puter.ai.speech2txt(new File(current.chunks, 'speech.webm', { type: 'audio/webm' }));
      const text = (typeof result === 'string' ? result : result?.text || '').trim();
      if (text) onText(text);
      else toast(`No words recognised from ${name}. Speak closer and try again.`);
    } catch (error) {
      console.warn('Transcription failed', error);
      toast(`Transcription failed: ${error?.message || error?.error?.message || 'check your connection and Puter sign-in'}`);
    } finally {
      button.disabled = false;
    }
  }

  let starting = false;
  button.addEventListener('click', async () => {
    if (starting) return;
    if (session) return stop();
    starting = true;
    try {
      await start();
    } catch (error) {
      console.warn('Recording failed', error);
      session?.media.getTracks().forEach((track) => track.stop());
      session?.audio?.close();
      session = null;
      toast('Recording could not start. Try again, or pick another microphone in Toolbox, App.');
    } finally {
      starting = false;
    }
  });
}
