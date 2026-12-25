'use strict';

// Inside the locked box: does what the app asks of Puter and sends back plain data.
(() => {
  const APP = `http://127.0.0.1:${location.port}`;
  const streams = new Map();
  let count = 0;
  let signedIn = null;

  const say = (message) => parent.postMessage({ puter: true, ...message }, APP);
  const report = () => {
    const now = window.puter?.auth?.isSignedIn?.() === true;
    if (now !== signedIn) say({ event: 'auth', signedIn: (signedIn = now) });
  };

  const plain = (value) => {
    try {
      return JSON.parse(JSON.stringify(value ?? null));
    } catch {
      return String(value);
    }
  };
  // Puter rejects with objects of several shapes, and sometimes real errors.
  const failure = (error) => (error instanceof Error ? { thrown: true, ...plain({ ...error }), message: error.message, name: error.name } : plain(error));

  const run = {
    async chat(messages, options) {
      const response = await window.puter.ai.chat(messages, options);
      if (response?.[Symbol.asyncIterator]) {
        count += 1;
        streams.set(count, response[Symbol.asyncIterator]());
        return { stream: count };
      }
      return { value: response?.message || response?.success === false ? plain(response) : String(response ?? '') };
    },
    // One piece per request, so a stopped reply is read no further.
    async next(handle) {
      const stream = streams.get(handle);
      if (!stream) return { done: true };
      const { value, done } = await stream.next();
      if (done) streams.delete(handle);
      return { done: !!done, value: plain(value) };
    },
    async end(handle) {
      streams.get(handle)?.return?.()?.catch?.(() => {});
      streams.delete(handle);
    },
    async speech(file) {
      return plain(await window.puter.ai.speech2txt(file));
    },
    async signOut() {
      await window.puter.auth.signOut();
    },
    async token(token) {
      window.puter.setAuthToken(token);
    }
  };

  addEventListener('message', async (event) => {
    const { puter, id, op, args } = event.data || {};
    if (event.source !== parent || event.origin !== APP || !puter || !Object.hasOwn(run, op)) return;
    try {
      say({ id, ok: true, value: await run[op](...args) });
    } catch (error) {
      say({ id, ok: false, error: failure(error) });
    }
    report();
  });

  say({ event: 'ready', loaded: !!window.puter?.ai });
  report();
  setInterval(report, 500);
})();
