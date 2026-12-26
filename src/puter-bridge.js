// Puter's script never runs in the app's page. It runs in a frame on another
// origin, and this stands in for it as window.puter, passing messages.
const FRAME = `http://localhost:${location.port}`;
const NOT_LOADED = 'Puter.js did not load. Check your internet connection and restart, or choose a model from "My API Keys".';

const box = document.querySelector('#puterBox');
const frame = box.querySelector('iframe');
const waiting = new Map();
let sequence = 0;
let asks = 0;
let signedIn = false;
let ready;
let loaded;

function start() {
  ready = new Promise((resolve) => { loaded = resolve; });
  setTimeout(loaded, 20000, false);
  frame.src = `${FRAME}/puter.html`;
}

async function call(op, ...args) {
  if (!await ready) throw new Error(NOT_LOADED);
  sequence += 1;
  const id = sequence;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, op });
    frame.contentWindow.postMessage({ puter: true, id, op, args }, FRAME);
  });
}

// Puter asks for sign-in inside its own page, so that page is brought forward.
async function asking(op, ...args) {
  asks += 1;
  if (!signedIn) box.classList.add('open');
  try {
    return await call(op, ...args);
  } finally {
    asks -= 1;
    if (!asks) box.classList.remove('open');
  }
}

const stream = (handle) => ({
  [Symbol.asyncIterator]: () => ({
    next: () => call('next', handle),
    return: () => call('end', handle).then(() => ({ done: true }))
  })
});

const puter = {
  ai: {
    async chat(messages, options) {
      const reply = await asking('chat', messages, options);
      return reply.stream ? stream(reply.stream) : reply.value;
    },
    speech2txt: (file) => asking('speech', file)
  },
  auth: {
    isSignedIn: () => signedIn,
    signOut() {
      signedIn = false;
      call('signOut').catch(() => {});
    }
  },
  setAuthToken(token) {
    call('token', token).catch(() => {});
  }
};

// A sign-in kept by an earlier version moves into the box, once.
async function moveLogin() {
  const token = localStorage.getItem('puter.auth.token');
  if (!token) return;
  await call('token', token);
  localStorage.removeItem('puter.auth.token');
  localStorage.removeItem('puter.app.id');
}

addEventListener('message', (event) => {
  const data = event.data;
  if (event.source !== frame.contentWindow || event.origin !== FRAME || !data?.puter) return;
  if (data.event === 'ready') {
    if (!data.loaded) delete puter.ai;
    loaded(data.loaded);
    if (data.loaded) moveLogin().catch(() => {});
    return;
  }
  if (data.event === 'auth') {
    signedIn = data.signedIn === true;
    if (signedIn) box.classList.remove('open');
    return;
  }
  const request = waiting.get(data.id);
  if (!request) return;
  waiting.delete(data.id);
  if (data.ok) request.resolve(data.value);
  else {
    // Always a real Error, whatever Puter threw, with what it said kept on it.
    const said = data.error && typeof data.error === 'object' ? data.error : { message: String(data.error || '') };
    request.reject(Object.assign(new Error(said.message || said.error?.message || 'Puter could not answer.'), said));
  }
});

// Closing gives up on what was waiting for the sign-in, and clears Puter's dialog.
box.querySelector('button').addEventListener('click', () => {
  box.classList.remove('open');
  for (const [id, request] of waiting) {
    if (request.op !== 'chat' && request.op !== 'speech') continue;
    waiting.delete(id);
    request.reject(new Error('Sign-in was closed.'));
  }
  start();
});

window.puter = puter;
start();
