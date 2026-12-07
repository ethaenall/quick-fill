import { cases } from './fixtures.mjs';

const results = [];
function record(name, pass) {
  const row = document.createElement('li');
  row.textContent = (pass ? 'Pass — ' : 'Fail — ') + name;
  document.querySelector('#results').append(row);
  results.push({ name, pass });
}

// The installed content script runs only in the top frame. Keep it separate
// from the signed shared.js loaded as a normal script in the synthetic form.
function hasWidget() {
  return [...document.documentElement.children].some(el => el.tagName === 'DIV' &&
    el.style.position === 'fixed' && el.style.zIndex === '2147483647' &&
    el.style.right === '16px' && el.style.bottom === '16px' && el.shadowRoot === null);
}
async function probeInstalledExtension() {
  const existedBefore = hasWidget();
  const probe = document.querySelector('#probe');
  const input = document.createElement('input');
  input.type = 'password';
  input.autocomplete = 'new-password';
  const label = document.createElement('label');
  label.textContent = 'Extension detection field';
  label.append(input);
  probe.append(label);
  const end = Date.now() + 10000;
  while (!hasWidget() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 100));
  const detected = !existedBefore && hasWidget();
  record('Installed extension displays its widget on this site', detected);
  // Put a populated code box in the real top frame. No mailbox request is needed.
  const code = document.createElement('input');
  code.autocomplete = 'one-time-code';
  code.value = '083916';
  const codeLabel = document.createElement('label');
  codeLabel.textContent = 'Existing code';
  codeLabel.append(code);
  let changed = false;
  code.addEventListener('input', () => { changed = true; });
  code.addEventListener('change', () => { changed = true; });
  probe.replaceChildren(codeLabel);
  await new Promise(resolve => setTimeout(resolve, 1500));
  record('Installed extension preserves an existing code on the page', detected && code.value === '083916' && !changed);
}

async function run() {
  const frame = document.querySelector('iframe');
  if (!frame.contentWindow.AF) await new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
  const { AF, document: doc, FormData } = frame.contentWindow;
  const form = doc.querySelector('form');
  for (const [index, fixture] of cases.entries()) {
    const split = fixture.boxes || 1;
    form.replaceChildren();
    for (let i = 0; i < split; i++) {
      const input = doc.createElement('input');
      input.name = fixture.fieldLabel ? 'answer' : 'code';
      if (fixture.fieldLabel) input.setAttribute('aria-label', fixture.fieldLabel);
      else input.autocomplete = i === 0 ? 'one-time-code' : 'off';
      input.maxLength = split > 1 ? 1 : fixture.max || 8;
      input.style.width = split > 1 ? '2em' : '10em';
      form.append(input);
    }
    const restored = fixture.restoreEvent ? (split > 1 ? '9' : '941036') : '';
    if (fixture.restoreEvent) {
      form.firstElementChild.addEventListener(fixture.restoreEvent, event => { event.target.value = restored; }, { once: true });
    }
    const events = { input: [], change: [] };
    const observe = ev => events[ev.type].push(ev.target.value);
    form.addEventListener('input', observe);
    form.addEventListener('change', observe);
    try {
      const response = await fetch('lookup/' + index, { method: 'POST' });
      if (!response.ok) throw new Error('Fixture lookup failed');
      const { found, code, autoFill } = await response.json();
      const fields = AF.collectFields(doc);
      const target = split > 1 ? AF.findSplitGroups(fields)[0] : fields.find(el => AF.classifyDescriptor(AF.describe(el)).label === 'otp');
      const eligible = !fixture.reviewOnly || autoFill === true;
      const filled = found && eligible && !!target && AF.fillOtp(target, code);
      const accepted = !!fixture.expected && !fixture.reject && !fixture.reviewOnly;
      // The site's normal submit handler serializes successful form controls.
      let submission, submitted;
      const challenge = 'challenge/' + index + '/';
      form.onsubmit = ev => {
        ev.preventDefault();
        const data = new FormData(form);
        submitted = [...data.values()];
        submission = fetch(challenge + 'submit', { method: 'POST', body: new URLSearchParams(data) });
      };
      form.requestSubmit();
      const reply = await submission;
      const account = await fetch(challenge + 'account');
      const expectedEvents = accepted ? (split > 1 ? [...fixture.expected] : [fixture.expected]) : [];
      record(fixture.title, !!target && (!fixture.reviewOnly || autoFill === false) && fields.length === split && found === !!fixture.expected &&
        code === fixture.expected && filled === accepted && submitted?.length === split &&
        reply.status === (accepted ? 200 : 403) && account.status === (accepted ? 200 : 403) &&
        submitted.join('') === (accepted ? fixture.expected : restored) &&
        ['input', 'change'].every(type => JSON.stringify(events[type]) === JSON.stringify(expectedEvents)));
    } finally {
      form.removeEventListener('input', observe);
      form.removeEventListener('change', observe);
    }
  }
  if (verifyInstalled) await probeInstalledExtension();
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
  frame.src = 'toolbar';
  await loaded;
  const popup = frame.contentDocument;
  record('Toolbar projects time savings from synthetic fill counts',
    !popup.getElementById('rates').hidden &&
    ['saved', 'perDay', 'perMonth', 'perYear'].map(id => popup.getElementById(id).textContent).join('/') ===
    '2m 20s/10s/5m 4s/1h 1m');
  popup.getElementById('code').click();
  await new Promise(resolve => setTimeout(resolve, 0));
  record('Toolbar offers manual recovery for an unfamiliar form', popup.getElementById('manualCode').open &&
    popup.activeElement === popup.getElementById('manualFind') && !popup.getElementById('manualValue') &&
    frame.contentWindow.fixtureLookups === 0);
  frame.remove();
}

try {
  await run();
} catch {
  record('Fixture completed without an exception', false);
}
const ok = results.every(result => result.pass);
document.querySelector('#status').textContent = ok ? 'All checks passed. You can close this tab.' :
  'One or more checks failed. If the extension widget is missing, check Safari’s Quick Fill permission for this test site.';
await fetch('results', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(results) });
