// Talks to the local helper. The content script never touches the network, so web pages can't reach the token.
const api = globalThis.browser ?? globalThis.chrome;
// Only the Windows worker imports this adapter before loading the shared handlers.
const win = globalThis.quickFillWindows;

const DEFAULT_SETTINGS = {
  autoOtp: true,
  profileMode: 'chip', // 'chip' = one click to fill, 'auto' = fill safe fields on load, 'off'
  autoSensitive: false, // in auto mode also fill phone/address/dob without a click
  profileOrigins: [],
  trustedPromptSites: [],
  useLocalModel: false,
  plusAddress: false,
  passwordButton: true, // offer a 'Strong password' button on sign-up forms (click only, never automatic)
  disabledHosts: [],
};

const legacyPrivateKeys = ['settings', 'profile', 'helperConnection', 'appleMailQuickSetup'];
let privateState;
let privateStore;
let privateWrites = Promise.resolve();

function extensionDatabase() {
  // Safari has no storage.local access-level control. This database belongs to
  // the extension origin, while a content script uses its page's origin.
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('quick-fill-private', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Private storage is blocked'));
    request.onsuccess = () => {
      const db = request.result;
      const transact = (mode, operation) => new Promise((done, failed) => {
        const tx = db.transaction('state', mode);
        const result = operation(tx.objectStore('state'));
        tx.oncomplete = () => done(result.result);
        tx.onabort = () => failed(tx.error);
      });
      resolve({ get: () => transact('readonly', store => store.get('privateState')),
        set: state => transact('readwrite', store => store.put(state, 'privateState')) });
    };
  });
}

async function initializePrivateState() {
  const local = api.storage.local;
  if (local.setAccessLevel) {
    try { await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }); } catch {}
  }
  privateStore = await extensionDatabase();
  const [existing, legacy] = await Promise.all([privateStore.get(), local.get(legacyPrivateKeys)]);
  privateState = existing;
  if (!existing) {
    const { token, helperUrl, profileOrigins, trustedPromptSites, autoSensitive, modelConsent, useLocalModel, ...settings } = legacy.settings || {};
    // The old area was writable from content contexts. Require fresh approval
    // for capabilities that disclose profile data or forward field descriptions.
    if (settings.profileMode === 'auto') settings.profileMode = 'chip';
    privateState = { settings, profile: legacy.profile || {}, profileVersion: crypto.randomUUID(), helperConnection: legacy.helperConnection,
      appleMailQuickSetup: legacy.appleMailQuickSetup === true };
    // An empty install also gets a record so public keys can never be re-imported.
    await privateStore.set(privateState);
  }
  // Remove legacy records only after the protected write has committed.
  const obsolete = legacyPrivateKeys.filter(key => Object.hasOwn(legacy, key));
  if (obsolete.length) await local.remove(obsolete);
}
const privateReady = initializePrivateState().then(() => true, () => false);

async function getPrivateState() {
  if (!await privateReady) throw Error('Private storage is unavailable');
  return privateState;
}

function updatePrivateState(update) {
  const work = privateWrites.then(async () => {
    const current = await getPrivateState();
    const next = update(current);
    if (next === current) return false;
    await privateStore.set(next);
    privateState = next;
    return true;
  });
  privateWrites = work.catch(() => {});
  return work;
}

function resolvedSettings({ settings }) {
  const merged = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Array.isArray(merged[key])) {
      if (Array.isArray(settings?.[key])) merged[key] = settings[key].filter(value => typeof value === 'string');
    } else if (typeof settings?.[key] === typeof merged[key]) merged[key] = settings[key];
  }
  merged.useLocalModel = !win && settings?.modelConsent === true;
  if (win) merged.autoSensitive = false;
  return merged;
}

async function getSettings() { return resolvedSettings(await getPrivateState()); }


async function helper(path, init = {}, pinned) {
  if (win) return win.request(path, init.signal);
  const { helperConnection, settings, appleMailQuickSetup } = pinned || await getPrivateState();
  const paired = helperConnection?.channelVersion === 1 && /^[A-Za-z0-9_-]{43}$/.test(helperConnection.token);
  if (!paired && !(path.startsWith('/code?') && appleMailQuickSetup === true)) return { ok: false, reason: 'no-token' };
  if (path.startsWith('/code?')) {
    const q = new URLSearchParams(path.slice(6));
    const deadline = Date.now() + Math.min(20, Math.max(0, Number(q.get('wait')) || 0)) * 1000;
    const trustedSender = q.get('trustedSender') || '';
    const fields = {
      host: q.get('host'),
      since: Number(q.get('since')),
      passive: q.get('passive') === '1',
      ...(trustedSender ? { trustedSender } : {}),
    };
    for (;;) {
      if (init.signal?.aborted) return { ok: false, reason: 'cancelled' };
      const data = await nativeCode(appleMailQuickSetup === true ? 'lookupAppleMailCode' : 'lookupCode', fields);
      if (!data.ok) return data;
      if (data.found || data.manualOnly || Date.now() >= deadline) return { ok: true, data };
      await new Promise(resolve => setTimeout(resolve, Math.min(500, deadline - Date.now())));
    }
  }
  try {
    const timeout = AbortSignal.timeout(path === '/health' ? 5000 : 30000);
    if (settings?.modelConsent === true && path === '/classify-pinned') path += '?model=1';
    const res = await QuickFillChannel.request(helperConnection, path === '/health' ? '/settings/health' : path, {
      ...init,
      signal: init.signal && timeout ? AbortSignal.any([init.signal, timeout]) : init.signal || timeout,
    });
    if (res.status === 401) return { ok: false, reason: 'bad-token' };
    const data = await res.json();
    if (!res.ok || data?.ok === false) return { ok: false, reason: data?.error || 'http-' + res.status };
    return { ok: true, data };
  } catch {
    return { ok: false, reason: 'helper-offline' };
  }
}

let gmailRevision = 0;

// Safari can include sender.tab for an options page, so identify our actual page URL.
// A web-page content script cannot become an options page by omitting sender.tab.
function isExtensionControl(sender) {
  try {
    const page = new URL(sender.url || sender.tab?.url);
    const own = new URL(api.runtime.getURL(''));
    return ['safari-web-extension:', 'webkit-extension:', 'moz-extension:', 'chrome-extension:'].includes(page.protocol)
      && page.protocol === own.protocol && page.host === own.host
      && ['/options.html', '/popup.html', '/diagnostics.html', '/review.html', '/setup.html'].includes(page.pathname)
      && (sender.frameId === undefined || sender.frameId === 0);
  } catch { return false; }
}

function controlPage(sender, name) {
  return isExtensionControl(sender) && new URL(sender.url || sender.tab?.url).pathname === '/' + name;
}

async function nativeCode(action, fields = {}) {
  if (win) return win.unlock(action, fields);
  try {
    const result = await api.runtime.sendNativeMessage('com.ethan.quickfill', { action, ...fields });
    if (result?.ok === true) return result;
    if (action === 'appleMailSetup') return { ok: false, embedded: result?.embedded === true, reason: 'mailbox-offline' };
    if (['invalid-account','invalid-client','not-configured','authorization-pending','authorization-timeout','authorization-cancelled','authorization-denied','scope-mismatch','account-mismatch','credential-store-error','network-error','access-denied','authorization-failed','callback-unavailable','revocation-failed'].includes(result?.error)) return {ok:false, reason:result.error};
    if (!win && result?.reason === 'auth-cancelled' && typeof result.retryHandle === 'string') {
      return { ok: false, reason: 'auth-cancelled', retryHandle: result.retryHandle };
    }
    if (['auth-cancelled', 'auth-failed', 'superseded', 'inactive', 'expired', 'mailbox-offline'].includes(result?.reason)) return { ok: false, reason: result.reason };
  } catch {}
  return { ok: false, reason: 'auth-unavailable' };
}

async function gmailConfig(pinned) {
  const revision = gmailRevision;
  const current = pinned || await getPrivateState();
  const h = await helper('/health', {}, current);
  if (!h.ok) return { enabled: false, mode: 'direct', reason: h.reason };
  if (win) return { ...h.data.gmail, enabled: false };
  const status = await nativeCode('gmailStatus');
  if (revision !== gmailRevision) return { enabled: false, mode: 'direct', reason: 'connection-changed' };
  return { ...h.data.gmail, api:status.api ?? {state:'error',error:'credential-store-error'}, enabled:false };
}

async function directGmailStatus() {
  if (!win) return gmailConfig();
  const r = await win.request('/gmail/status');
  return r.ok ? r.data : { mode:'direct',state:r.reason,reason:r.reason };
}

let statQueue = Promise.resolve();
const codeRequests = new Map();
let pendingEvents = [];
let eventTimer = null;
let eventFlush = Promise.resolve();
function flushEvents() {
  clearTimeout(eventTimer); eventTimer = null;
  const events = pendingEvents.splice(0, 64);
  if (events.length) eventFlush = eventFlush.then(() => helper('/events', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }),
  })).catch(() => {});
  if (pendingEvents.length) eventTimer = setTimeout(flushEvents, 250);
  return eventFlush;
}

// Manual disclosure tickets live only in the extension background, never in page DOM.
const reviews = new Map();
const approving = new Set();
const approvedProfiles = new Map();
const attemptedFills = new Map();
let policyRevision = 0;
const discardedThrough = new Map();
let reviewsDirty = false;
let reviewSession = api.storage.session;
let reviewPersistence = Promise.resolve();
// Only profile reviews and non-secret suppression metadata survive worker restart.
const reviewsReady = (async () => {
  if (!reviewSession) return;
  if (reviewSession.setAccessLevel) await reviewSession.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const saved = await reviewSession.get('manualReviews');
  if (saved.manualReviews) reviewsDirty = true;
  for (const [id, ticket] of (saved.manualReviews?.tickets || []).slice(-32)) {
    if (ticket.kind !== 'profile' || ticket.schema !== 1 || !ticket.profileVersion) continue;
    if (ticket.urlHash && ticket.expiresAt > Date.now()) reviews.set(id, ticket);
  }
  for (const [key, expires] of (saved.manualReviews?.attempts || []).slice(-64)) {
    if (expires > Date.now()) attemptedFills.set(key, expires);
  }
  for (const [key, received] of (saved.manualReviews?.through || []).slice(-32)) {
    if (received + 600_000 > Date.now()) discardedThrough.set(key, received);
  }
  await persistReviews();
})().catch(() => { reviewSession = null; });
let cleanupTimer;
function persistReviews() {
  if (!reviewsDirty) return reviewPersistence;
  // Suspended workers can't run timers. Restore and authorization check the
  // clock independently, and discard stale session records on the next wake.
  const now = Date.now();
  const deadlines = [];
  for (const [id, ticket] of reviews) {
    if (ticket.expiresAt <= now) {
      reviews.delete(id);
      closeReview(ticket, id).catch(() => {});
    } else deadlines.push(ticket.expiresAt);
  }
  for (const [key, received] of discardedThrough) {
    if (received + 600_000 <= now) discardedThrough.delete(key);
    else deadlines.push(received + 600_000);
  }
  for (const [key, expires] of attemptedFills) {
    if (expires <= now) attemptedFills.delete(key);
    else deadlines.push(expires);
  }
  clearTimeout(cleanupTimer);
  if (deadlines.length) cleanupTimer = setTimeout(() => { reviewsDirty = true; persistReviews(); }, Math.min(...deadlines) - now);
  reviewsDirty = false;
  if (!reviewSession) return reviewPersistence;
// Only profile reviews and non-secret suppression metadata survive worker restart.
  const tickets = [...reviews].filter(([, ticket]) => ticket.kind === 'profile');
  const manualReviews = { tickets, through: [...discardedThrough], attempts: [...attemptedFills] };
  reviewPersistence = reviewPersistence.then(() => reviewSession?.set({ manualReviews })).catch(() => { reviewSession = null; });
  return reviewPersistence;
}
function webSite(sender) {
  try {
    const u = new URL(sender.url || sender.tab?.url);
    return sender.frameId === 0 && Number.isInteger(sender.tab?.id) && u.protocol === 'https:' && !u.username && !u.password ? u : null;
  } catch { return null; }
}
function profileSite(sender, settings) {
  const site = webSite(sender);
  return site && site.hostname !== 'mail.google.com' && settings.profileMode !== 'off' && !settings.disabledHosts.includes(site.hostname) ? site : null;
}

function matchesProfileTicket(ticket, sender, site) {
  return ticket.tabId === sender.tab.id && ticket.url === site.origin
    && (!ticket.browserDocumentId || ticket.browserDocumentId === sender.documentId);
}

function requestedProfileFields(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > 100) return null;
  const ids = new Set();
  const specs = [];
  for (const field of fields) {
    if (!field || !Number.isInteger(field.index) || field.index < 0 || field.index >= 100 || ids.has(field.index)
        || !globalThis.AF.PROFILE_LABELS.includes(field.label)) return null;
    ids.add(field.index);
    specs.push({ index: field.index, label: field.label, type: field.type === 'date' ? 'date' : '',
      placeholder: ['dd/mm', 'yyyy/mm'].includes(field.dateFormat) ? field.dateFormat : '',
      maxlength: Number.isSafeInteger(field.maxlength) && field.maxlength > 0 ? field.maxlength : 0 });
  }
  return specs;
}

const profileLabels = {
  email: 'Email', firstName: 'First name', lastName: 'Last name', fullName: 'Full name', username: 'Username',
  phone: 'Phone', street: 'Street address', address2: 'Address line 2', city: 'City', state: 'State or province',
  zip: 'Postal code', country: 'Country', company: 'Company', dob: 'Birthday', dobDay: 'Birth day',
  dobMonth: 'Birth month', dobYear: 'Birth year',
};

function profileValues(state, url, fields) {
  const host = new URL(url).hostname;
  const parts = host.replace(/^www\./, '').split('.');
  const brand = parts[parts.length >= 3 && ['co', 'com', 'org', 'net'].includes(parts[parts.length - 2]) ? parts.length - 3 : Math.max(0, parts.length - 2)] || '';
  const ctx = { plusAddress: state.settings?.plusAddress === true, brand };
  return fields.flatMap(field => {
    const value = globalThis.AF.valueFor(field.label, state.profile || {}, ctx, field);
    return typeof value === 'string' && value ? [{ index: field.index, label: profileLabels[field.label], value }] : [];
  });
}

function fillValues(state, url, fields) {
  return profileValues(state, url, fields).map(({ index, value }) => ({ index, value }));
}

function validOrigins(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const origins = new Set();
  for (const raw of text.split(/\s+/).filter(Boolean)) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.origin !== raw.replace(/\/$/, '') || url.host.includes('*')) return null;
      origins.add(url.origin);
    } catch { return null; }
  }
  return [...origins];
}

function validHostDomain(value) {
  const domain = String(value || '').trim().toLowerCase();
  if (!domain || domain.length > 253 || !domain.includes('.')) return '';
  const labels = domain.split('.');
  if (/^\d+$/.test(labels[labels.length - 1])) return '';
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? domain : '';
}

function validPromptSites(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const seen = new Map();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+@\s+/);
    if (parts.length !== 2) return null;
    let rawHost = parts[0].trim();
    if (/^https:\/\//i.test(rawHost)) {
      try {
        const u = new URL(rawHost);
        if (u.protocol !== 'https:' || u.port || u.username || u.password || u.pathname !== '/' || u.search || u.hash) return null;
        rawHost = u.hostname;
      } catch { return null; }
    }
    const host = validHostDomain(rawHost);
    const sender = validHostDomain(parts[1]);
    if (!host || !sender) return null;
    if (seen.has(host) && seen.get(host) !== sender) return null;
    seen.set(host, sender);
    if (seen.size > 64) return null;
  }
  return [...seen.entries()].map(([host, sender]) => `${host} @ ${sender}`);
}

function trustedSenderFor(settings, host) {
  const target = validHostDomain(host);
  if (!target || !Array.isArray(settings?.trustedPromptSites)) return '';
  for (const entry of settings.trustedPromptSites) {
    if (typeof entry !== 'string') continue;
    const parts = entry.split(' @ ');
    if (parts.length === 2 && parts[0] === target) return validHostDomain(parts[1]);
  }
  return '';
}

async function notifyTabs(type) {
  try {
    const tabs = await api.tabs.query({});
    await Promise.allSettled(tabs.filter(tab => Number.isInteger(tab.id)).map(tab => api.tabs.sendMessage(tab.id, { type }, { frameId: 0 })));
  } catch {}
}

async function settingsChanged() {
  gmailRevision++;
  if (!win) nativeCode('invalidateCodes').catch(() => {});
  await Promise.all([invalidateCodeRequests(), notifyTabs('settingsChanged')]);
}

async function fingerprint(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function newReview(sender, data, revision = policyRevision) {
  const site = webSite(sender);
  if (!site || (data.kind !== 'profile' && site.port) || (data.kind !== 'copy' && (!data.documentId || !data.snapshotId))) return null;
  const urlHash = await fingerprint(site.href);
  if (revision !== policyRevision) return null;
  for (const [id, ticket] of reviews) if (ticket.expiresAt < Date.now() || (ticket.tabId === sender.tab.id && (ticket.kind === 'copy') === (data.kind === 'copy'))) reviews.delete(id);
  while (reviews.size >= 32) reviews.delete(reviews.keys().next().value);
  reviewsDirty = true;
  const id = crypto.randomUUID();
  reviews.set(id, { ...data, tabId: sender.tab.id, url: site.origin, urlHash, expiresAt: Math.min(Date.now() + 120_000, data.expiresAt || Infinity) });
  return id;
}
function reviewFor(id) {
  const ticket = reviews.get(id);
  if (ticket && ticket.url?.startsWith('https://') && ticket.expiresAt > Date.now()) return ticket;
  if (ticket) reviewsDirty = true;
  reviews.delete(id); if (ticket) closeReview(ticket, id).catch(() => {}); return null;
}

async function closeReview(ticket, reviewId) {
  if (ticket.kind === 'copy') return;
  try { await api.tabs.sendMessage(ticket.tabId, { type: 'reviewClosed', documentId: ticket.documentId, snapshotId: ticket.snapshotId, reviewId }); } catch {}
}

function allowedSource(candidate, settings) {
  if (win) return ['gmail', 'outlook'].includes(candidate.source);
  if (candidate.source === 'gmail') return candidate.browserPreview === false;
  return candidate.source === 'messages' || candidate.source === 'mail';
}

function validCode(code) {
  return typeof code === 'string' && /^(?:[A-Za-z0-9]{4,8}|\d{9})$/.test(code);
}

function validCandidate(c, site, settings) {
  const age = Date.now() - c.receivedAt;
  return !site.port && !settings.disabledHosts.includes(site.hostname) && allowedSource(c, settings) &&
    c.found === true && (!c.boundHost || c.boundHost === site.hostname) &&
    (win ? validCode(c.code) && win.hasReceipt(c.handle) : (!Object.hasOwn(c, 'code') && typeof c.handle === 'string'
      && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(c.handle)
      && Number.isInteger(c.length) && c.length >= 4 && c.length <= 9)) &&
    Number.isSafeInteger(c.receivedAt) && age >= 0 && age < 600_000;
}

// Display only a complete mailbox domain. Display names, phone numbers and
// local parts can themselves contain codes or misleading destination text.
function reviewCandidate(c) {
  if (!win) return { handle: c.handle, length: c.length, source: c.source, receivedAt: c.receivedAt,
    browserPreview: c.browserPreview, matched: !!c.boundHost, expiresAt: c.receivedAt + 600_000 };
  const address = String(c.from || '').trim().toLowerCase();
  const mailbox = /^[^<>]*<([^<>]+)>$/.exec(address)?.[1] || address;
  const domain = /^[^<>\s,@]+@([a-z0-9.-]+\.[a-z]{2,63})$/.exec(mailbox)?.[1];
  const safeDomain = domain && domain.length <= 253 && domain.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    !domain.replace(/[.-]/g, '').includes(c.code.toLowerCase());
  return {
    code: c.code, handle: c.handle, source: c.source, receivedAt: c.receivedAt, browserPreview: c.browserPreview,
    matched: !!c.boundHost, from: safeDomain ? domain : '', expiresAt: c.receivedAt + 600_000,
  };
}

// Only the helper's match and a live, unambiguous field may start a prompt.
async function tryInstantFill(sender, target, request, candidate) {
  const { source, receivedAt, promptFill } = candidate;
  const length = win ? candidate.code.length : candidate.length;
  const site = webSite(sender);
  if (!site || site.port || !target.documentId || !target.snapshotId || promptFill !== true) return null;

  const tabId = sender.tab.id;
  const signal = request.controller.signal;
  const ready = async (afterUnlock) => {
    try {
      const [tab, field] = await Promise.all([
        api.tabs.get(tabId),
        api.tabs.sendMessage(tabId, { type: 'checkUnlockTarget', ...target, url: site.href, length, afterUnlock }, { frameId: 0 }),
      ]);
      return tab.active === true && (!tab.url || tab.url === site.href) && field?.ready === true && !signal.aborted;
    } catch { return false; }
  };
  const key = [site.hostname, source, receivedAt].join('|');
  if (!(await ready(false)) || attemptedFills.has(key)) return null;
  // One attempt per message, even if a site redraws the form or reloads.
  for (const [prior, expires] of attemptedFills) if (expires <= Date.now()) attemptedFills.delete(prior);
  if (attemptedFills.size >= 64) attemptedFills.delete(attemptedFills.keys().next().value);
  attemptedFills.set(key, receivedAt + 600_000);
  reviewsDirty = true;
  persistReviews();

  const id = crypto.randomUUID();
  const cancel = () => { nativeCode('cancelFill', { id }); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const verdict = await nativeCode('unlockForFill', { id, host: site.hostname, handle: candidate.handle });
    if (verdict.reason === 'inactive') {
      attemptedFills.delete(key);
      reviewsDirty = true;
    }
    if (verdict.ok !== true) return verdict;
    const code = win ? candidate.code : verdict.code;
    if (verdict.authorized !== true || verdict.automatic || !validCode(code) || code.length !== length) return null;
    const [current, settings] = await Promise.all([ready(true), getSettings()]);
    if (!current || settings.autoOtp !== true || !validCandidate(candidate, site, settings)) return null;
    return { ok: true, found: true, code, source, autoFill: false, unlocked: true };
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function invalidateCodeRequests() {
  policyRevision++;
  for (const request of codeRequests.values()) request.controller.abort();
  for (const [id, ticket] of reviews) if (ticket.kind !== 'profile') {
    reviews.delete(id);
    reviewsDirty = true;
    closeReview(ticket, id).catch(() => {});
  }
  await persistReviews();
}

win?.onSessionEnd(invalidateCodeRequests);

const handlers = {
  async validateOrigins({ text }, sender) {
    if (!controlPage(sender, 'options.html')) return { ok: false };
    const origins = validOrigins(text);
    return origins ? { ok: true, origins } : { ok: false };
  },
  async mailConnection(msg, sender) {
    if (!win || !controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    if (msg.action === 'connect') {
      const invalidated = invalidateCodeRequests();
      const [result] = await Promise.all([win.manage(msg), invalidated]);
      return result;
    }
    return win.manage(msg);
  },
  async getSettings(_msg, sender) {
    const s = await getSettings();
    if (!isExtensionControl(sender)) {
      const site = webSite(sender);
      const origin = site?.origin;
      s.profileOrigins = Array.isArray(s.profileOrigins) && s.profileOrigins.includes(origin) ? [origin] : [];
      s.trustedPromptSites = [];
      s.disabledHosts = s.disabledHosts.includes(site?.hostname) ? [site.hostname] : [];
    }
    return s;
  },
  async getProfile(_msg, sender) {
    if (!controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    const { profile = {} } = await getPrivateState();
    return { ok: true, profile };
  },
  async saveProfile({ profile, preferences, origins, promptSites }, sender) {
    if (!controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    const profileOrigins = validOrigins(origins);
    if (!profileOrigins) return { ok: false, reason: 'invalid-origins' };
    const trustedPromptSites = promptSites === undefined ? undefined : validPromptSites(promptSites);
    if (promptSites !== undefined && !trustedPromptSites) return { ok: false, reason: 'invalid-prompt-sites' };
    if (!profile || typeof profile !== 'object' || !preferences || !['off', 'chip', 'auto'].includes(preferences.profileMode)) return { ok: false, reason: 'invalid-fields' };
    const cleaned = {};
    for (const key of Object.keys(profileLabels)) {
      if (['fullName', 'dobDay', 'dobMonth', 'dobYear'].includes(key) || !Object.hasOwn(profile, key)) continue;
      if (typeof profile[key] !== 'string' || profile[key].length > 1000) return { ok: false, reason: 'invalid-fields' };
      if (profile[key].trim()) cleaned[key] = profile[key].trim();
    }
    let policyChanged = false;
    let profileChanged = false;
    await updatePrivateState(state => {
      const settings = {
        ...state.settings,
        profileMode: preferences.profileMode,
        profileOrigins,
        ...(trustedPromptSites !== undefined ? { trustedPromptSites } : {}),
      };
      for (const key of (win ? ['autoOtp', 'passwordButton'] : ['autoOtp', 'passwordButton', 'modelConsent', 'plusAddress', 'autoSensitive'])) {
        if (typeof preferences[key] === 'boolean') settings[key] = preferences[key];
      }
      policyChanged = JSON.stringify(settings) !== JSON.stringify(state.settings);
      profileChanged = Object.keys(cleaned).some(key => cleaned[key] !== state.profile?.[key])
        || Object.keys(state.profile || {}).some(key => state.profile[key] && !Object.hasOwn(cleaned, key));
      if (!policyChanged && !profileChanged) return state;
      return { ...state, settings, profile: cleaned, profileVersion: crypto.randomUUID() };
    });
    if (policyChanged) await settingsChanged();
    else if (profileChanged) await notifyTabs('profileChanged');
    return { ok: true };
  },
  async setSiteDisabled({ host, disabled }, sender) {
    if (!controlPage(sender, 'popup.html')) return { ok: false, reason: 'extension-only' };
    if (typeof disabled !== 'boolean' || typeof host !== 'string') return { ok: false };
    try { if (new URL('https://' + host).hostname !== host) return { ok: false }; } catch { return { ok: false }; }
    if (await updatePrivateState(state => {
      const disabledHosts = new Set(resolvedSettings(state).disabledHosts);
      if (disabledHosts.has(host) === disabled) return state;
      disabled ? disabledHosts.add(host) : disabledHosts.delete(host);
      return { ...state, settings: { ...state.settings, disabledHosts: [...disabledHosts] }, profileVersion: crypto.randomUUID() };
    })) await settingsChanged();
    return { ok: true };
  },
  async autoProfile({ fields }, sender) {
    const state = await getPrivateState();
    const s = resolvedSettings(state), site = profileSite(sender, s);
    if (!site || s.profileMode !== 'auto' || !s.profileOrigins.includes(site.origin)) return { ok: false, reason: 'disabled' };
    const specs = requestedProfileFields(fields);
    if (!specs) return { ok: false, reason: 'invalid-fields' };
    return { ok: true, values: fillValues(state, site.origin, specs.filter(field => s.autoSensitive === true || globalThis.AF.SAFE_LABELS.has(field.label))) };
  },
  async requestProfile({ documentId, snapshotId, fields }, sender) {
    const state = await getPrivateState();
    if (!profileSite(sender, resolvedSettings(state))) return { ok: false, reason: 'disabled' };
    const specs = requestedProfileFields(fields);
    if (!specs || ![documentId, snapshotId].every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))) return { ok: false, reason: 'invalid-fields' };
    const reviewId = await newReview(sender, { kind: 'profile', schema: 1, documentId, snapshotId, fields: specs,
      profileVersion: state.profileVersion, browserDocumentId: sender.documentId });
    return { ok: !!reviewId, reviewId };
  },
  async openReview({ reviewId }, sender) {
    const t = reviewFor(reviewId), site = webSite(sender);
    if (!t || !site || t.tabId !== sender.tab.id || (t.kind === 'profile' && !matchesProfileTicket(t, sender, site)) || t.urlHash !== await fingerprint(site.href)) return { ok: false, reason: 'expired' };
    await api.tabs.create({ url: api.runtime.getURL('review.html') + '#' + reviewId, active: true });
    return { ok: true };
  },
  async codePolicy(_msg, sender) {
    if (!controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    return nativeCode('getCodePolicy');
  },
  async testCodeUnlock(_msg, sender) {
    if (!controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    return nativeCode('testCodeUnlock');
  },
  async setCodeRiskMode({ enabled }, sender) {
    if (!controlPage(sender, 'options.html') || typeof enabled !== 'boolean') return { ok: false, reason: 'extension-only' };
    return { ok: false, reason: 'unsupported' };
  },
  async readReview({ reviewId }, sender) {
    if (!controlPage(sender, 'review.html')) return { ok: false, reason: 'extension-only' };
    const t = reviewFor(reviewId);
    if (!t) return { ok: false, reason: 'expired' };
    if (t.kind === 'profile') {
      const state = await getPrivateState();
      if (state.profileVersion !== t.profileVersion) return { ok: false, reason: 'expired' };
      const fields = profileValues(state, t.url, t.fields).map(({ label, value }) => ({ label, value }));
      return { ok: true, kind: 'profile', url: t.url, fields, expiresAt: t.expiresAt };
    }
    if (t.lookup) {
      // A page can request this empty ticket but only the private review tab
      // can search for weak matches or learn that nothing matched.
      const revision = policyRevision;
      {
        const r = await helper(t.lookup);
        const settings = await getSettings();
        if (revision !== policyRevision || reviewFor(reviewId) !== t) return { ok: false, reason: 'expired' };
        if (!r.ok) return r;
        if (t.lookup) {
          if (!validCandidate(r.data, new URL(t.url), settings) || r.data.brandMatch !== true) {
            return { ok: true, waiting: true, expiresAt: t.expiresAt };
          }
          const candidate = reviewCandidate(r.data);
          candidate.expiresAt = Math.min(t.expiresAt, candidate.expiresAt);
          Object.assign(t, candidate);
          delete t.lookup;
          reviewsDirty = true;
        }
      }
    }
    return { ok: true, kind: t.kind, url: t.url, source: t.source, from: t.from,
      matched: t.matched, expiresAt: t.expiresAt };
  },
  async approveReview({ reviewId }, sender) {
    if (!controlPage(sender, 'review.html')) return { ok: false, reason: 'extension-only' };
    const t = reviewFor(reviewId);
    if (!t || t.lookup || approving.has(reviewId)) return { ok: false, reason: 'expired' };
    const revision = policyRevision;
    approving.add(reviewId);
    let claimed = false, code;
    try {
      const host = new URL(t.url).hostname;
      if (t.kind !== 'profile') {
        const auth = await nativeCode('authorizeCode', { host, id: crypto.randomUUID(), handle: t.handle });
        if (!win && auth.reason === 'auth-cancelled' && auth.retryHandle) t.handle = auth.retryHandle;
        code = win ? t.code : auth.code;
        if (auth.ok !== true || auth.authorized !== true || auth.automatic || !validCode(code) || (!win && code.length !== t.length)) return { ok: false, reason: auth.reason || 'auth-unavailable' };
      }
      const s = await getSettings();
      if (s.disabledHosts.includes(host) || (t.kind === 'profile' && s.profileMode === 'off')) return { ok: false, reason: 'disabled' };
      if (t.kind === 'profile') {
        const state = await getPrivateState();
        if (state.profileVersion !== t.profileVersion || !profileValues(state, t.url, t.fields).length) return { ok: false, reason: 'stale-target' };
      } else if (!allowedSource(t, s)) {
        return { ok: false, reason: 'disabled' };
      }
      const tab = await api.tabs.get(t.tabId);
      // Some browsers withhold tab.url. Form commits verify location.href and
      // the original document in the content script. Copy has no such target.
      if ((tab.url || t.kind === 'copy') && await fingerprint(tab.url || '') !== t.urlHash) return { ok: false, reason: 'stale-target' };
      if (reviewFor(reviewId) !== t) return { ok: false, reason: 'expired' };
      if (t.kind !== 'copy') await api.tabs.update(t.tabId, { active: true });
      if (reviewFor(reviewId) !== t) return { ok: false, reason: 'expired' };
      reviews.delete(reviewId); reviewsDirty = true; claimed = true;
      await persistReviews();
      if (t.expiresAt <= Date.now() || (t.kind !== 'profile' && (revision !== policyRevision || (win && !win.hasReceipt(t.handle))))) return { ok: false, reason: 'expired' };
      if (t.kind === 'copy') return { ok: true, code, expiresAt: t.expiresAt };
      if (t.kind === 'profile') approvedProfiles.set(reviewId, t);
      return await api.tabs.sendMessage(t.tabId, { type: 'commitReview', reviewId, documentId: t.documentId, snapshotId: t.snapshotId,
        origin: t.url, kind: t.kind, ...(t.kind === 'code' ? { code, source: t.source } : {}) }, { frameId: 0 });
    } catch { return { ok: false, reason: 'stale-target' }; }
    finally {
      approving.delete(reviewId);
      approvedProfiles.delete(reviewId);
      if (claimed) await closeReview(t, reviewId);
    }
  },
  async redeemProfile({ reviewId, documentId, snapshotId }, sender) {
    const t = approvedProfiles.get(reviewId);
    if (!t || t.documentId !== documentId || t.snapshotId !== snapshotId) return { ok: false, reason: 'stale-target' };
    const state = await getPrivateState();
    const site = profileSite(sender, resolvedSettings(state));
    if (!site || !matchesProfileTicket(t, sender, site) || await fingerprint(site.href) !== t.urlHash
        || approvedProfiles.get(reviewId) !== t || t.expiresAt <= Date.now() || state !== privateState
        || state.profileVersion !== t.profileVersion) return { ok: false, reason: 'stale-target' };
    approvedProfiles.delete(reviewId);
    return { ok: true, values: fillValues(state, site.origin, t.fields) };
  },
  async discardReview({ reviewId, consume = false }, sender) {
    const t = reviewFor(reviewId), site = webSite(sender);
    if (t && (isExtensionControl(sender) || (site && t.tabId === sender.tab.id && t.urlHash === await fingerprint(site.href)))) {
      reviews.delete(reviewId); reviewsDirty = true;
      if (isExtensionControl(sender)) await closeReview(t, reviewId);
      if ((t.handle || t.code) && consume === true) {
        const key = t.tabId + ':' + t.documentId;
        discardedThrough.set(key, Math.max(discardedThrough.get(key) || 0, t.receivedAt));
        while (discardedThrough.size > 32) discardedThrough.delete(discardedThrough.keys().next().value);
      }
    }
    return { ok: true };
  },
  async appleMailSetup(_msg, sender) {
    if (win || !isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    const status = await nativeCode('appleMailSetup');
    if (!status.ok) return status;
    const enabled = status.enabled === true;
    await updatePrivateState(state => (state.appleMailQuickSetup === true) === enabled ? state : { ...state, appleMailQuickSetup: enabled });
    return { ok: true, enabled, embedded: status.embedded === true };
  },
  async selectAppleMail({ enabled }, sender) {
    if (win || typeof enabled !== 'boolean' || !['options.html', 'setup.html', 'popup.html'].some(name => controlPage(sender, name))) {
      return { ok: false, reason: 'extension-only' };
    }
    await invalidateCodeRequests();
    const result = await nativeCode('selectAppleMail', { enabled });
    if (!result.ok || result.enabled !== enabled) return { ok: false, reason: 'mailbox-offline' };
    await updatePrivateState(state => ({ ...state, appleMailQuickSetup: enabled }));
    return { ok: true, enabled, embedded: result.embedded === true };
  },
  async pairHelper({ port, token, channelVersion }, sender) {
    if (win || !controlPage(sender, 'options.html')) return { ok: false, reason: 'extension-only' };
    if (channelVersion !== 1 || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      return { ok: false, reason: 'invalid-pairing' };
    }
    try {
      const connection = { token, channelVersion, helperUrl: QuickFillChannel.address(port) };
      const res = await QuickFillChannel.request(connection, '/ready', { signal: AbortSignal.timeout(5000) });
      if (!res.ok || (await res.json()).mailboxProtocol !== 3) return { ok: false, reason: 'bad-token' };
      await invalidateCodeRequests();
      await updatePrivateState(state => ({ ...state, helperConnection: connection }));
      gmailRevision++;
      nativeCode('invalidateCodes').catch(() => {});
      return { ok: true };
    } catch { return { ok: false, reason: 'helper-offline' }; }
  },
  async health(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    const r = await helper('/health');
    if (r.ok && !win) {
      const status = await nativeCode('gmailStatus');
      r.data.gmail = {...r.data.gmail, api:status.api ?? {state:'error',error:'credential-store-error'}};
    }
    return r;
  },
  async findCodeForPopup({ tabId, url }, sender) {
    if (!isExtensionControl(sender) || (sender.url || sender.tab?.url) !== api.runtime.getURL('popup.html')) {
      return { ok: false, reason: 'extension-only' };
    }
    const isCurrent = async () => {
      const tab = await api.tabs.get(tabId).catch(() => null);
      return tab?.active === true && tab.url === url;
    };
    if (typeof url !== 'string' || !Number.isInteger(tabId) || !(await isCurrent())) return { ok: false, reason: 'stale-target' };
    const site = new URL(url);
    if (site.protocol !== 'https:' || site.port || site.username || site.password) return { ok: false, reason: 'invalid-site' };
    if ((await getSettings()).disabledHosts.includes(site.hostname)) return { ok: false, reason: 'disabled' };
    const windowMs = 10 * 60_000, revision = policyRevision;
    {
      const r = await helper(`/code?host=${encodeURIComponent(site.hostname)}&since=${Date.now() - windowMs}&wait=2`);
      if (!r.ok) return { ok: false, reason: r.reason };
      if (!(await isCurrent())) return { ok: false, reason: 'stale-target' };
      const settings = await getSettings();
      if (!validCandidate(r.data, site, settings) || revision !== policyRevision || r.data.brandMatch !== true) {
        return { ok: true, found: false };
      }
      const reviewId = await newReview({ frameId: 0, url, tab: { id: tabId } }, { kind: 'copy', ...reviewCandidate(r.data) }, revision);
      if (!reviewId) return { ok: false, reason: 'expired' };
      await persistReviews();
      await api.tabs.create({ url: api.runtime.getURL('review.html') + '#' + reviewId, active: true });
      return { ok: true, found: true };
    }
  },
  async getCode({ host, since, wait, exclude, requestId, documentId, snapshotId, manual }, sender) {
    const site = webSite(sender);
    if (!site || site.port || site.hostname !== host) return { ok: false, reason: 'invalid-site' };
    const key = sender.tab.id;
    const revision = policyRevision, settings = await getSettings();
    if (settings.disabledHosts.includes(host) || (manual !== true && settings.autoOtp !== true)) return { ok: false, reason: 'disabled' };
    codeRequests.get(key)?.controller.abort();
    const consumed = Array.isArray(exclude) ? exclude.filter(v => typeof v === 'string' && /^(?:[A-Za-z0-9]{4,8}|\d{9})$/.test(v)).slice(-50) : [];
    const cutoff = Math.max(Number(since) || 0, (discardedThrough.get(key + ':' + documentId) ?? -1) + 1);
    const trustedSender = trustedSenderFor(settings, host);
    const lookup = `/code?host=${encodeURIComponent(host)}&since=${cutoff}` +
      (trustedSender ? '&trustedSender=' + encodeURIComponent(trustedSender) : '') +
      (win ? '&exclude=' + encodeURIComponent(consumed.join(',')) : '');
    if (manual === true) {
      const reviewId = await newReview(sender, { kind: 'code', documentId, snapshotId, lookup: lookup + '&wait=3' }, revision);
      return reviewId ? { ok: true, reviewId } : { ok: false, reason: 'stale-target' };
    }
    const request = { id: String(requestId || '').slice(0, 80), host, controller: new AbortController() };
    codeRequests.set(key, request);
    const current = () => !request.controller.signal.aborted && codeRequests.get(key) === request && revision === policyRevision;
    try {
      const r = await helper(lookup + '&passive=1&wait=' + Math.max(0, Math.min(20, Number(wait) || 0)), { signal: request.controller.signal });
      if (!current()) return { ok: false, reason: 'cancelled' };
      if (!r.ok) return r;
      const c = r.data;
      if (c.manualOnly === true) return { ok: true, found: false, manualOnly: true };
      // Older helpers cannot attest to narrowed destination checks. Never
      // expose their hints, candidate metadata or errors to the page.
      if (c.passiveMatch !== true || c.browserPreview || !validCandidate(c, site, settings)) return { ok: true, found: false };
      const instant = await tryInstantFill(sender, { documentId, snapshotId }, request, c);
      if (!current()) return { ok: false, reason: 'cancelled' };
      if (instant?.ok && Date.now() < c.receivedAt + 600_000) return instant;
      return { ok: true, found: false };
    } finally { if (codeRequests.get(key) === request) codeRequests.delete(key); }
  },
  async cancelCode({ host, requestId }, sender) {
    let site;
    try { site = new URL(sender.url || sender.tab?.url); } catch { return { ok: false }; }
    if (sender.frameId !== 0 || site.protocol !== 'https:' || site.hostname !== host) return { ok: false };
    const key = sender.tab?.id ?? 'legacy';
    const request = codeRequests.get(key);
    if (request && request.host === host && request.id === requestId) { request.controller.abort(); codeRequests.delete(key); }
    return { ok: true };
  },
  async checkGmail(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    if (win) return directGmailStatus();
    const status = await directGmailStatus();
    if (status.mode !== 'direct' || !status.api?.connected) return status;
    const check = await nativeCode('checkGmail');
    return { ...status, api: { ...status.api, checkedAt: check.checkedAt || 0,
      ...(check.ok ? {} : {error:'unavailable'}) } };
  },
  async gmailConfig(_msg, sender) {
    if (isExtensionControl(sender)) return gmailConfig();
    return { enabled: false, reason: 'gmail-only' };
  },
  async gmailStatus(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    return await directGmailStatus();
  },
  async gmailClient({ client }, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    if (!client || typeof client !== 'object' || Array.isArray(client) || JSON.stringify(client).length > 65_536) return { ok: false, reason: 'invalid-client' };
    await invalidateCodeRequests();
    if (!win) await nativeCode('invalidateCodes');
    return nativeCode('gmailClient', { client });
  },
  async gmailConnect(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    await invalidateCodeRequests();
    if (!win) await nativeCode('invalidateCodes');
    const r = await nativeCode('gmailConnect');
    if (!r.ok) return r;
    try {
      const url = new URL(r.authorizationUrl);
      if (url.origin !== 'https://accounts.google.com' || url.username || url.password) return { ok: false, reason: 'invalid-authorization-url' };
      await api.tabs.create({ url: url.href, active: true });
      return { ok: true, pending: true, expiresAt: r.expiresAt };
    } catch { return { ok: false, reason: 'invalid-authorization-url' }; }
  },
  async gmailDisconnect(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    await invalidateCodeRequests();
    if (!win) await nativeCode('invalidateCodes');
    return nativeCode('gmailDisconnect');
  },
  async stat({ kind, n }) {
    if (!['codes', 'fields', 'passwords'].includes(kind)) return;
    const update = statQueue.then(async () => {
      const { stats = { codes: 0, fields: 0, passwords: 0, since: Date.now() } } = await api.storage.local.get('stats');
      stats[kind] = (stats[kind] || 0) + Math.max(0, Math.min(50, Number(n) || 0));
      await api.storage.local.set({ stats });
    });
    statQueue = update.catch(() => {});
    return update;
  },
  async telemetry({ event, source, outcome, reason, durationMs }, sender) {
    if (win) return { ok: true };
    let site;
    try { site = new URL(sender.url || sender.tab?.url); } catch { return { ok: false }; }
    if (sender.frameId !== 0 || site.protocol !== 'https:' || !['fill', 'confirmation', 'scan'].includes(event)) return { ok: false };
    // Tabs open during an update may still report every discovery tick.
    if (event === 'scan' && outcome !== 'found') return { ok: true };
    if (pendingEvents.length < 200) pendingEvents.push({ event, source, outcome, reason, durationMs });
    if (!eventTimer) eventTimer = setTimeout(flushEvents, 250);
    return { ok: true };
  },
  async performance(_msg, sender) {
    if (!isExtensionControl(sender)) return { ok: false, reason: 'extension-only' };
    await flushEvents();
    return helper('/stats');
  },
  async ingest() { return { ok: false, reason: 'off' }; },
  async classify({ fields }, sender) {
    const state = await getPrivateState();
    const s = resolvedSettings(state), site = webSite(sender);
    if (!site || site.hostname === 'mail.google.com' || s.disabledHosts.includes(site.hostname) || !s.useLocalModel) {
      return { ok: true, disabled: true, labels: {} };
    }
    if (!Array.isArray(fields) || !fields.length || fields.length > 12) return { ok: false, reason: 'invalid-fields' };
    const ids = new Set(), descriptors = [];
    for (const field of fields) {
      if (!field || typeof field.id !== 'string' || !/^(?:[0-9]|1[01])$/.test(field.id) || ids.has(field.id)) return { ok: false, reason: 'invalid-fields' };
      ids.add(field.id);
      const d = { id: field.id };
      for (const key of ['name', 'idAttr', 'placeholder', 'label', 'aria', 'type', 'autocomplete', 'inputmode']) {
        if (Object.hasOwn(field, key) && typeof field[key] === 'string') d[key] = field[key].slice(0, 160);
      }
      if (Number.isSafeInteger(field.maxlength) && field.maxlength >= 0) d.maxlength = Math.min(field.maxlength, 1024);
      descriptors.push(d);
    }
    const r = await helper('/classify-pinned', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fields: descriptors }) }, state);
    if (state !== privateState) return { ok: true, disabled: true, labels: {} };
    return r.ok ? { ok: true, disabled: r.data.disabled === true, labels: r.data.labels || {} } : r;
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = msg && Object.hasOwn(handlers, msg.type) && handlers[msg.type];
  if (!fn) return undefined;
  const answer = (async () => {
    await reviewsReady;
    try { return await fn(msg, sender || {}); }
    finally { await persistReviews(); }
  })();
  if (globalThis.browser) return answer;
  Promise.resolve(answer).then(sendResponse, () => sendResponse({ ok: false, reason: 'unavailable' }));
  return true;
});

// Keyboard shortcut -> tell the active tab to fill everything now.
if (api.commands) {
  api.commands.onCommand.addListener(async (cmd) => {
    if (cmd !== 'fill-now') return;
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (tab) api.tabs.sendMessage(tab.id, { type: 'fillNow' }).catch(() => {});
  });
}

if (api.runtime.onInstalled) api.runtime.onInstalled.addListener(details => {
  api.storage.local.remove('clsCache').catch(() => {});
  if (details.reason === 'install') api.tabs.create({ url: api.runtime.getURL(win ? 'options.html' : 'setup.html'), active: true }).catch(() => {});
});
