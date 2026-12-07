// This fixture lives inside a Safari iframe, separate from the installed extension.
// All replies come from a disposable helper. No native messaging or real credentials.
const tab = { id: 1, active: true, url: 'https://admissions.campus.edu/challenge' };
const sender = { id: 'fixture', frameId: 0, tab, url: tab.url };
const root = location.href.slice(0, location.href.lastIndexOf('/'));
// The trial-specific proxy uses the real encrypted channel to the disposable helper.
const QuickFillChannel = { request: (_, path, init) => fetch(root + path, init) };
const values = { helperConnection: {channelVersion:1, token:'x'.repeat(43)}, settings: { token: 'fixture', helperUrl: root, gmailTab: false, useLocalModel: false } };
const listeners = [];
let prompts = 0, promptTime;
globalThis.browser = {
  runtime: {
    id: sender.id,
    onMessage: { addListener(fn) { listeners.push(fn); } },
    sendMessage: m => listeners[0](m, sender),
    async sendNativeMessage(app, m) {
      if (app !== 'com.ethan.quickfill' || m.action !== 'unlockForFill' ||
          m.host !== new URL(tab.url).hostname || m.allowAutomatic !== false) throw Error('Unexpected prompt');
      prompts++;
      promptTime = performance.now();
      return { ok: true, authorized: true };
    },
  },
  tabs: { get: async () => tab, sendMessage: (_id, m) => listeners[1](m, sender) },
  storage: { local: {
    get: async () => structuredClone(values), set: async data => Object.assign(values, data),
    remove: async keys => { for (const key of keys) delete values[key]; },
  } },
};
const visible = !document.hidden;
Object.defineProperty(document, 'hidden', { value: false });
document.hasFocus = () => true;
const simulatedWindow = {
  addEventListener: addEventListener.bind(window), removeEventListener: removeEventListener.bind(window),
  getComputedStyle: getComputedStyle.bind(window), innerHeight, innerWidth, scrollX, scrollY,
};
simulatedWindow.top = simulatedWindow;
const form = document.querySelector('form');
const start = performance.now();
form.addEventListener('change', () => {
  const parts = [...new FormData(form).values()];
  if (parts.every(Boolean)) {
    const result = { parts, ms: performance.now() - start, promptMs: promptTime - start, prompts, visible };
    fetch(root + '/submit', { method: 'POST', body: JSON.stringify(result) }).then(() => parent.postMessage('submitted', location.origin));
  }
});
