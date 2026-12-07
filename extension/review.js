const api = globalThis.browser ?? globalThis.chrome;
const reviewId = location.hash.slice(1);
const $ = id => document.getElementById(id);
const pc = api.runtime.getManifest?.()?.background?.service_worker === 'windows.mjs';

const send = type => api.runtime.sendMessage({ type, reviewId });
let kind, expiresAt = 0, finished = false, timer;

function clearCode() {
  $('manualValue').value = '';
  $('manualResult').hidden = true;
  $('manualCopy').hidden = true;
}
function finish(message) {
  finished = true;
  clearTimeout(timer);
  clearCode();
  $('fields').replaceChildren();
  $('site').textContent = '';
  $('details').hidden = true;
  $('approve').hidden = true;
  $('cancel').hidden = true;
  $('status').textContent = message;
  send('discardReview').catch(() => {});
}
async function load() {
  const r = await send('readReview');
  if (finished) return;
  if (!r?.ok || r.expiresAt <= Date.now()) {
    finish(r?.reason && r.reason !== 'expired' ? 'Check your connection in Quick Fill settings and try again.' : 'Request expired. Return to the website and try again.');
    return;
  }
  if (r.waiting) {
    $('status').textContent = 'Looking for a recent code for this site. You can close this tab to stop.';
    timer = setTimeout(start, 750);
    return;
  }
  kind = r.kind;
  expiresAt = r.expiresAt;
  const url = new URL(r.url);
  $('site').textContent = url.origin;
  if (kind === 'profile') {
    for (const field of r.fields) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = field.label; dd.textContent = field.value;
      $('fields').append(dt, dd);
    }
    $('status').textContent = r.fields.length ? 'Your approval is required.' : 'No saved profile details match these fields. Add them in Quick Fill settings.';
    $('approve').hidden = !r.fields.length;
  } else {
    const copy = kind === 'copy';
    $('warning').textContent = !r.matched
      ? 'This message does not specify the exact website. Check where you requested the code. Names and senders can be forged.'
      : 'Check where you requested the code. The website can read it once you fill.';
    $('title').textContent = copy ? 'Unlock a code to copy' : 'Unlock a code to fill';
    $('destination').textContent = copy ? 'Requested for' : 'The code will be filled on';
    $('fields').textContent = [{ mail: 'Mail', messages: 'Messages', gmail: 'Gmail', outlook: 'Outlook' }[r.source],
      r.from ? 'Sender domain ' + r.from : 'Sender domain unavailable'].join(' · ');
    $('approve').textContent = copy ? 'Unlock and show code' : 'Unlock and fill';
    $('status').textContent = pc ? 'Approve with Windows Hello to continue.' : 'Use Touch ID or your Mac login password to continue.';
  }
  $('details').hidden = document.hidden;
  timer = setTimeout(() => finish('Request expired. Return to the website and try again.'), Math.max(0, expiresAt - Date.now()));
}
$('approve').addEventListener('click', async event => {
  if (!event.isTrusted || finished) return;
  $('approve').disabled = true;
  if (kind !== 'profile') $('status').textContent = pc ? 'Waiting for Windows Hello…' : 'Waiting for Mac authentication…';
  try {
    const r = await send('approveReview');
    if (finished) return;
    if (r?.ok && kind === 'copy' && r.code && r.expiresAt > Date.now() && !document.hidden) {
      expiresAt = Math.min(r.expiresAt, Date.now() + 60_000);
      clearTimeout(timer);
      timer = setTimeout(() => finish('Code hidden. Request another code to view it again.'), expiresAt - Date.now());
      $('manualValue').value = r.code;
      $('manualResult').hidden = false;
      $('approve').hidden = true;
      $('manualCopy').hidden = false;
      $('manualCopy').focus();
      $('title').textContent = 'Copy your code';
      $('cancel').textContent = 'Hide code';
      $('status').textContent = 'Copy the code and paste it into the sign-in field.';
    } else if (r?.ok && kind !== 'copy') {
      finish('Filled. You can close this tab.');
    } else if (['auth-cancelled', 'auth-unavailable', 'auth-failed'].includes(r?.reason) && expiresAt > Date.now()) {
      $('status').textContent = { 'auth-cancelled': 'Authentication canceled. The code is still locked.',
        'auth-unavailable': pc ? 'Test Windows Hello in Quick Fill settings.' : 'Mac authentication is unavailable. Check that the Quick Fill Safari extension is installed.',
        'auth-failed': pc ? 'Windows Hello could not verify you. Try again.' : 'Authentication failed. Try Touch ID or your Mac login password again.' }[r.reason];
      $('approve').disabled = false;
    } else {
      finish('The request expired or the form changed. Return to the website and try again.');
    }
  } catch { finish('Could not fill. Return to the website and try again.'); }
});
$('manualCopy').addEventListener('click', async event => {
  if (!event.isTrusted || finished || !$('manualValue').value || Date.now() >= expiresAt) return;
  try {
    await navigator.clipboard.writeText($('manualValue').value);
    finish('Copied. Paste the code into the sign-in field.');
  } catch {
    $('manualValue').focus(); $('manualValue').select();
    $('status').textContent = 'Press Command-C to copy the selected code.';
  }
});
$('cancel').addEventListener('click', () => {
  finish($('manualValue').value ? 'Code hidden.' : 'Request canceled.');
});
window.addEventListener('pagehide', () => {
  finish('Request closed.');
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && $('manualValue').value) finish('Code hidden. Request another code to view it again.');
  if (kind && !finished) {
    if (Date.now() >= expiresAt) finish('Request expired. Return to the website and try again.');
    else $('details').hidden = document.hidden;
  }
});
function start() {
  load().catch(() => finish('Could not load this request. Try Quick Fill again.'));
}
start();
