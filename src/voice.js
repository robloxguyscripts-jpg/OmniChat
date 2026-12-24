// Voice to text. Web Speech is tried first; Electron has no Google speech key, so
// when it fails the same recording is transcribed with Puter's speech2txt.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let session = null;

export function initVoice({ button, bars, onText, toast }) {
  async function start() {
    let media;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return toast('Microphone unavailable. Check Windows privacy settings.');
    }

    const current = session = { media, chunks: [], heard: false, webSpeechFailed: !Recognition };
    current.recorder = new MediaRecorder(media);
    current.recorder.ondataavailable = (event) => current.chunks.push(event.data);
    current.recorder.start();

    current.audio = new AudioContext();
    const analyser = current.audio.createAnalyser();
    analyser.fftSize = 64;
    current.audio.createMediaStreamSource(media).connect(analyser);
    const levels = new Uint8Array(analyser.frequencyBinCount);
    const draw = () => {
      analyser.getByteFrequencyData(levels);
      [...bars.children].forEach((bar, i) => {
        bar.style.transform = `scaleY(${0.15 + (levels[i * 3 + 1] / 255) * 0.85})`;
      });
      current.frame = requestAnimationFrame(draw);
    };
    draw();

    if (Recognition) {
      const recognition = current.recognition = new Recognition();
      recognition.continuous = true;
      recognition.lang = navigator.language;
      recognition.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          if (!event.results[i].isFinal) continue;
          current.heard = true;
          onText(event.results[i][0].transcript.trim());
        }
      };
      recognition.onerror = () => {
        current.webSpeechFailed = true;
        toast('Recording. Click the mic again to transcribe with Puter.');
      };
      recognition.start();
    }

    button.classList.add('recording');
    bars.classList.add('live');
  }

  async function stop() {
    const current = session;
    session = null;
    button.classList.remove('recording');
    bars.classList.remove('live');
    cancelAnimationFrame(current.frame);
    current.recognition?.stop();
    const stopped = new Promise((resolve) => { current.recorder.onstop = resolve; });
    current.recorder.stop();
    await stopped;
    current.media.getTracks().forEach((track) => track.stop());
    current.audio.close();

    if (current.heard || !current.webSpeechFailed) return;
    button.disabled = true;
    try {
      if (!window.puter?.ai?.speech2txt) throw new Error('Puter.js is not loaded');
      const result = await window.puter.ai.speech2txt(new File(current.chunks, 'speech.webm', { type: 'audio/webm' }));
      const text = (typeof result === 'string' ? result : result?.text || '').trim();
      if (text) onText(text);
      else toast('No speech detected.');
    } catch (error) {
      console.warn('Transcription failed', error);
      toast('Transcription failed. Windows voice typing (Win+H) also works here.');
    } finally {
      button.disabled = false;
    }
  }

  let starting = false;
  button.addEventListener('click', async () => {
    if (starting) return;
    if (session) return stop();
    starting = true;
    await start();
    starting = false;
  });
}
