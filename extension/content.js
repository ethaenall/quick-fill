(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const AF = globalThis.AF;
  if (!AF || window.top !== window) return; // top frame only: keeps code-stealing via embedded frames off the table

  const host = location.hostname;
  if (location.origin === 'https://mail.google.com') return;
  let settings = null;
  let items = []; // profile-fillable fields [{el,label,d}]
  let pwFields = []; // visible password inputs (only ever filled on an explicit click)
  let otpTarget = null; // element or array of split boxes
  let otpSince = 0;
  const LOOKBACK_MS = 10 * 60_000; // codes often arrive before the box is noticed (slow email, page opened earlier)
  let otpPolling = false;
  let activePoll = null;
  let pollSerial = 0;
  const pollPrefix = Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  let pendingCode = null;
  const randomId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
  const documentId = randomId();
  let manualSnapshot = null;
  let profileRevision = 0;
  let settingsRevision = 0;
  const descriptor = el => JSON.stringify([AF.describe(el), el.maxLength, el.type, el.getAttribute?.('autocomplete'), el.options ? Array.from(el.options, o => [o.value, o.text, o.disabled]) : null]);
  function capture(kind, targets) {
    return { id: randomId(), kind, url: location.href, profileRevision,
      targets: targets.map(el => ({ el, value: el.value, descriptor: descriptor(el) })) };
  }
  function snapshotValid(snapshot, targets = snapshot?.targets) {
    return snapshot && location.href === snapshot.url && !settings.disabledHosts.includes(host)
      && (snapshot.kind !== 'profile' || snapshot.profileRevision === profileRevision)
      && targets.every(({ el, value, descriptor: d }) => el.ownerDocument === document && el.isConnected && !el.disabled && !el.readOnly && AF.isVisible(el) && el.value === value && descriptor(el) === d);
  }
  function validateField(snapshot, requireOnScreen = false) {
    const fields = new Map(snapshot?.targets.map(target => [target.el, target]));
    return (el, expectedValue) => {
      const field = fields.get(el);
      if (!field || (requireOnScreen && !AF.onScreen(el))) return false;
      return snapshotValid(snapshot, [expectedValue === undefined ? field : { ...field, value: expectedValue }]);
    };
  }
  function clearReview(consume = false) {
    if (pendingCode?.reviewId) api.runtime.sendMessage({ type: 'discardReview', reviewId: pendingCode.reviewId, consume }).catch(() => {});
    pendingCode = null; manualSnapshot = null;
  }
  async function openReview(reviewId) {
    const r = await api.runtime.sendMessage({ type: 'openReview', reviewId });
    if (!r?.ok) { const wasCode = manualSnapshot?.kind === 'code'; clearReview(); toast('This review expired. Checking again…'); if (wasCode) pollCode(true); }
  }
  function describeProfileTargets(selected) {
    return selected.map(({ label, d }, index) => ({ index, label, type: d.type, maxlength: d.maxlength,
      dateFormat: /dd.?mm/i.test(d.placeholder) ? 'dd/mm' : /yyyy.?mm/i.test(d.placeholder) ? 'yyyy/mm' : '' }));
  }
  async function reviewProfile() {
    if (!profileEnabled()) return { ok: false, reason: 'disabled' };
    const selected = items.filter(({el}) => !el.value && el.ownerDocument === document && el.isConnected && !el.disabled && !el.readOnly && AF.isVisible(el)).slice(0, 100);
    if (!selected.length) return { ok: false, reason: 'no-fields' };
    stopPolling(); clearReview();
    const snapshot = capture('profile', selected.map(i => i.el));
    manualSnapshot = snapshot;
    const r = await api.runtime.sendMessage({ type: 'requestProfile', documentId, snapshotId: snapshot.id, fields: describeProfileTargets(selected) });
    if (!r?.ok || !snapshotValid(snapshot) || manualSnapshot !== snapshot) return { ok: false, reason: 'stale-target' };
    pendingCode = { reviewId: r.reviewId };
    await openReview(r.reviewId);
    return { ok: true };
  }
  const usedCodes = new Map();
  function rememberUsed(code) {
    clearTimeout(usedCodes.get(code));
    usedCodes.set(code, setTimeout(() => usedCodes.delete(code), LOOKBACK_MS));
    if (usedCodes.size > 50) {
      const oldest = usedCodes.keys().next().value;
      clearTimeout(usedCodes.get(oldest));
      usedCodes.delete(oldest);
    }
  }
  let modelLabels = new WeakMap(); // review suggestions for this document's live fields only
  let scanScheduled = false;
  let autoAttempts = new WeakMap();
  let autoPending = false;
  let chipShown = false;
  let modelPending = false;
  let modelRetryAt = 0;
  let failedBatch = '';
  let targetGeneration = 0;
  let otpDetectedAt = 0;
  let profileTargets = [];
  const observedRoots = new WeakSet();

  // ---------- tiny floating widget (closed shadow root, so the page can't read it) ----------
  let widget = null;
  function ui() {
    if (widget) return widget;
    const hostEl = document.createElement('div');
    hostEl.style.cssText = 'all:initial;z-index:2147483647;';
    const root = hostEl.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .bar{font:13px -apple-system,system-ui,sans-serif;display:flex;gap:6px;align-items:center;background:rgba(28,28,30,.94);color:#fff;
          padding:8px 10px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);backdrop-filter:blur(8px)}
        button{font:inherit;border:0;border-radius:8px;padding:6px 10px;cursor:pointer;background:#0a84ff;color:#fff}
        button.x{background:transparent;color:#aaa;padding:4px 6px}
        .msg{max-width:260px}
      </style>
      <div class="bar"><span class="msg"></span><span class="btns"></span><button class="x" title="Dismiss">✕</button></div>`;
    const bar = root.querySelector('.bar');
    root.querySelector('.x').onclick = () => hide();
    widget = { hostEl, root, bar, msg: root.querySelector('.msg'), btns: root.querySelector('.btns') };
    return widget;
  }
  // Fixed overlays can allocate a full WebKit graphics layer on every fill.
  // Track the viewport only for the few seconds a status message is visible.
  function alignStatus() {
    widget.hostEl.style.right = (16 - window.scrollX) + 'px';
    widget.hostEl.style.bottom = (16 - window.scrollY) + 'px';
  }
  function hide() {
    window.removeEventListener?.('scroll', alignStatus);
    if (widget && widget.hostEl.isConnected) widget.hostEl.remove();
  }
  function show(message, buttons = [], autoHideMs = 0) {
    const w = ui();
    w.msg.textContent = message;
    w.btns.replaceChildren(
      ...buttons.map(([label, fn]) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.onclick = event => { if (event.isTrusted) fn(); };
        return b;
      }),
    );
    const style = w.hostEl.style;
    if (autoHideMs && !buttons.length && window.getComputedStyle?.(document.documentElement).position === 'static') {
      style.position = 'absolute';
      alignStatus();
      window.addEventListener('scroll', alignStatus, { passive: true });
    } else {
      window.removeEventListener?.('scroll', alignStatus);
      style.position = 'fixed';
      style.right = style.bottom = '16px';
    }
    if (!w.hostEl.isConnected) document.documentElement.appendChild(w.hostEl);
    clearTimeout(w.timer);
    if (autoHideMs) w.timer = setTimeout(hide, autoHideMs);
  }
  const toast = (m) => show(m, [], 3500);

  // ---------- scanning ----------
  function profileEnabled() {
    return location.protocol === 'https:' && host !== 'mail.google.com'
      && settings && settings.profileMode !== 'off' && !settings.disabledHosts.includes(host);
  }
  async function loadState() {
    const revision = settingsRevision;
    const next = await api.runtime.sendMessage({ type: 'getSettings' });
    if (settingsRevision !== revision) return;
    if (!Array.isArray(next?.disabledHosts)) throw Error('Quick Fill settings unavailable');
    settings = next;
  }

  async function scan() {
    if (!settings || settings.disabledHosts.includes(host)) return;
    const started = performance.now();
    const fields = AF.collectFields(document, watchRoot);
    const splitGroups = AF.findSplitGroups(fields);
    const inSplit = new Set(splitGroups.flat());

    const found = [];
    const pws = [];
    const unknown = [];
    let singleOtp = null;
    for (const el of fields) {
      if (inSplit.has(el)) continue;
      const d = AF.describe(el);
      let { label } = AF.classifyDescriptor(d);
      const fromModel = label === 'unknown';
      if (fromModel && settings.useLocalModel) {
        const cached = modelLabels.get(el);
        if (cached?.descriptor === JSON.stringify(d)) label = cached.label;
        else if (el.tagName === 'INPUT' && /^(text|tel|number|search|)$/.test(d.type === 'input' ? '' : d.type) && (d.label || d.placeholder || d.name || d.aria)) unknown.push({ el, d });
      }
      if (label === 'otp') singleOtp = singleOtp || el;
      else if (label === 'password') pws.push(el);
      else if (AF.PROFILE_LABELS.includes(label)) found.push({ el, label, d, fromModel });
    }
    const nextProfileTargets = found.map(({ el, label, d }) => ({ el, label, signature: AF.signature(d) }));
    if (nextProfileTargets.length !== profileTargets.length || nextProfileTargets.some((item, i) => item.el !== profileTargets[i].el || item.label !== profileTargets[i].label || item.signature !== profileTargets[i].signature)) {
      chipShown = false; profileTargets = nextProfileTargets;
    }
    items = found;
    pwFields = pws;

    // Classify unknown fields independently: a known OTP box never waits for a model.
    const batchKey = unknown.length && settings.useLocalModel ? JSON.stringify(unknown.slice(0, 12).map(u => AF.signature(u.d))) : '';
    if (batchKey && !document.hidden && !modelPending && (batchKey !== failedBatch || Date.now() >= modelRetryAt)) {
      modelPending = true;
      const revision = settingsRevision;
      const batch = unknown.slice(0, 12).map((u, i) => ({ id: String(i), ...u.d }));
      // Retry a transient failure once. New fields and explicit fill attempts
      // can always retry, but an unchanged idle page must not wake the helper.
      const retry = (disabled = false) => {
        if (settingsRevision !== revision) return;
        modelRetryAt = disabled || failedBatch === batchKey ? Infinity : Date.now() + 30_000;
        failedBatch = batchKey;
      };
      api.runtime.sendMessage({ type: 'classify', fields: batch }).then(r => {
        if (settingsRevision !== revision || !settings.useLocalModel) return;
        if (!r?.ok || !Object.keys(r.labels || {}).length) { retry(r?.disabled); return; }
        let accepted = false;
        for (const [i, u] of unknown.slice(0, 12).entries()) {
          const label = r.labels[String(i)];
          if (!['unknown', 'otp', ...AF.PROFILE_LABELS].includes(label)) continue;
          modelLabels.set(u.el, { descriptor: JSON.stringify(u.d), label });
          accepted = true;
        }
        if (!accepted) { retry(); return; }
        failedBatch = '';
        schedule();
      }).catch(() => retry()).finally(() => { modelPending = false; });
    }

    const newTarget = splitGroups[0] || singleOtp;
    const boxes = t => t ? (Array.isArray(t) ? t : [t]) : [];
    const nextBoxes = boxes(newTarget), previousBoxes = boxes(otpTarget);
    // a different box, or a split group that finished rendering later, counts as a new target
    const changed = nextBoxes.length !== previousBoxes.length || nextBoxes.some((el, i) => el !== previousBoxes[i]);
    otpTarget = newTarget;
    if (changed) { targetGeneration++; clearReview(); stopPolling(); hide(); }
    if (otpTarget && changed) { otpSince = Date.now() - LOOKBACK_MS; otpDetectedAt = performance.now(); }
    if (otpTarget && changed && settings.autoOtp && targetEmpty() && !document.hidden) {
      measure('scan', { outcome: 'found', durationMs: performance.now() - started });
      pollCode();
    }

    offerProfile();
  }

  // ---------- profile ----------
  function looksLikeSignup(fields) {
    const pw = document.querySelectorAll('input[type=password]').length;
    const newPw = !!document.querySelector('input[autocomplete="new-password"]');
    const labels = new Set(fields.map((i) => i.label).filter((l) => !['email', 'username'].includes(l)));
    return pw >= 2 || newPw || labels.size >= 2 || (pw >= 1 && fields.some(item => ['email', 'username'].includes(item.label)));
  }

  const track = (kind, n = 1) => { if (n > 0) api.runtime.sendMessage({ type: 'stat', kind, n }).catch(() => {}); };
  const measure = (event, data = {}) => api.runtime.sendMessage({ type: 'telemetry', event, ...data }).catch(() => {});

  function fillStrongPassword() {
    if (location.protocol !== 'https:' || settings.disabledHosts.includes(host) || settings.profileMode === 'off' || !settings.passwordButton) return;
    const snapshot = capture('password', pwFields);
    const limits = pwFields.map(el => el.maxLength).filter(n => n > 0);
    const maxLength = limits.length ? Math.min(...limits) : 0;
    if (maxLength && maxLength < 8) return toast('This form limits passwords to fewer than 8 characters. Choose one manually.');
    const pw = AF.generatePassword(maxLength);
    const n = AF.fillPasswords(pwFields, pw, { validate: validateField(snapshot, true) });
    if (n) track('passwords');
    if (!n) return toast('No empty, visible new-password field found');
    // Not stored anywhere by the extension. Safari offers to save it to Passwords on submit; Copy is a safety net.
    show('Strong password filled. Save it in your password manager before leaving this page.', [
      ['Copy', () => navigator.clipboard.writeText(pw).then(() => toast('Password copied'), () => toast('Could not copy'))],
    ]);
  }

  function automaticProfileAllowed() {
    return profileEnabled() && settings.profileMode === 'auto' && settings.profileOrigins?.includes(location.origin);
  }

  async function autoFillProfile(known) {
    if (autoPending || document.hidden || !document.hasFocus()) return;
    // Leave scrolled-out fields eligible when they enter the viewport. Do not
    // refill a field the user cleared after an automatic attempt.
    const selected = known.filter(({ el, label, d }) => !el.value && (settings.autoSensitive === true || AF.SAFE_LABELS.has(label))
      && el.ownerDocument === document && AF.onScreen(el) && autoAttempts.get(el) !== AF.signature(d)).slice(0, 100);
    if (!selected.length) return;
    selected.forEach(({ el, d }) => autoAttempts.set(el, AF.signature(d)));
    const snapshot = capture('profile', selected.map(i => i.el));
    const revision = settingsRevision;
    autoPending = true;
    try {
      const r = await api.runtime.sendMessage({ type: 'autoProfile', fields: describeProfileTargets(selected) });
      if (!r?.ok || settingsRevision !== revision || !automaticProfileAllowed() || document.hidden || !document.hasFocus() || !snapshotValid(snapshot)) return;
      track('fields', AF.fillProfileValues(snapshot.targets, r.values, { validate: validateField(snapshot, true) }));
    } finally { autoPending = false; }
  }

  function offerProfile() {
    if (!profileEnabled()) return;
    const canPassword = settings.passwordButton && pwFields.length && (pwFields.length >= 2 || pwFields.some((e) => /new-password/.test(e.getAttribute('autocomplete') || '')));
    if (!items.length && !canPassword) return;
    const known = items.filter(item => !item.fromModel);
    const knownForm = canPassword || looksLikeSignup(known);
    if (!knownForm && (known.length === items.length || !looksLikeSignup(items))) return;
    const automatic = knownForm && automaticProfileAllowed();
    if (automatic) autoFillProfile(known).catch(() => {});
    const buttons = [];
    if (items.length && (!automatic || items.some(i => i.fromModel || (settings.autoSensitive !== true && !AF.SAFE_LABELS.has(i.label))))) {
      buttons.push(['Review my info', () => reviewProfile().catch(() => toast('Could not open review'))]);
    }
    if (canPassword) buttons.push(['Strong password', fillStrongPassword]);
    if (pendingCode || otpTarget || chipShown) return;
    if (!buttons.length) return;
    chipShown = true; // once per page, otherwise the observer would keep re-offering it
    show('Form ready to fill', buttons);
  }

  // ---------- verification codes ----------
  async function requestCodeOnce(session, wait) {
    session.snapshot = capture('code', Array.isArray(otpTarget) ? otpTarget : [otpTarget]);
    return await api.runtime.sendMessage({ type: 'getCode', manual: session.manual, documentId, snapshotId: session.snapshot.id, requestId: session.id, host, since: otpSince, wait, exclude: [...usedCodes.keys()] });
  }

  function targetEmpty() {
    return otpTarget && (Array.isArray(otpTarget) ? otpTarget : [otpTarget]).every(el => !el.value);
  }

  function stopPolling() {
    if (activePoll) api.runtime.sendMessage({ type: 'cancelCode', host, requestId: activePoll.id }).catch(() => {});
    activePoll = null; otpPolling = false;
  }

  function targetUsable(generation = targetGeneration) {
    const boxes = Array.isArray(otpTarget) ? otpTarget : [otpTarget];
    return generation === targetGeneration && !document.hidden && !settings.disabledHosts.includes(host)
      && boxes.every(el => el && el.isConnected && !el.disabled && !el.readOnly && AF.isVisible(el));
  }

  // A match can unlock in place only while the original, sole code field is
  // visible and empty. Recompute this after the system dialog closes.
  function instantTarget(snapshot, length) {
    if (!snapshot || !document.hasFocus() || !targetUsable() || !targetEmpty() || !snapshotValid(snapshot)) return false;
    const boxes = snapshot.targets.map(t => t.el);
    if (boxes.length > 1 ? boxes.length !== length : boxes[0].maxLength > 0 && boxes[0].maxLength < length) return false;
    if (!boxes.every(AF.onScreen)) return false;
    const fields = AF.collectFields(document);
    const groups = AF.findSplitGroups(fields);
    const split = new Set(groups.flat());
    const singles = fields.filter(el => !split.has(el) && AF.classifyDescriptor(AF.describe(el)).label === 'otp');
    if (groups.length + singles.length !== 1) return false;
    const current = groups[0] || singles;
    return current.length === boxes.length && current.every((el, i) => el === boxes[i]);
  }

  async function checkUnlockTarget(msg) {
    // macOS may send the result just before returning focus to Safari.
    if (msg.afterUnlock && !document.hidden && !document.hasFocus()) {
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); window.removeEventListener('focus', done); resolve(); };
        const timer = setTimeout(done, 750);
        window.addEventListener('focus', done, { once: true });
      });
    }
    const snapshot = activePoll?.snapshot;
    return { ready: snapshot?.id === msg.snapshotId && msg.documentId === documentId &&
      msg.url === location.href && instantTarget(snapshot, msg.length) };
  }

  function showCodeReview() {
    // Mount on field detection, never on arrival of private mail.
    show('Quick Fill', [['Review code', () => {
      if (pendingCode?.reviewId) openReview(pendingCode.reviewId);
      else pollCode(true);
    }]]);
  }

  function deliver(r, generation = targetGeneration) {
    if (!targetUsable(generation)) return 'cancelled';
    if (r.reviewId && activePoll?.manual) {
      manualSnapshot = activePoll?.snapshot;
      if (!snapshotValid(manualSnapshot)) return 'cancelled';
      pendingCode = r;
      measure('confirmation', { source: r.source, outcome: 'shown' });
      return 'confirmation';
    }
    if (!/^[A-Za-z0-9]{4,8}$/.test(r.code) && !(r.unlocked === true && /^\d{9}$/.test(r.code))) return 'failed';
    if (r.unlocked !== undefined && !instantTarget(activePoll?.snapshot, r.code.length)) return 'cancelled';
    if (usedCodes.has(r.code)) return 'used';
    const sourceName = { mail: 'Mail', gmail: 'Gmail', messages: 'Messages', outlook: 'Outlook' }[r.source] || r.source;
    const expectedBoxes = Array.isArray(otpTarget) ? [...otpTarget] : [otpTarget];
    const expectedValues = expectedBoxes.map(el => el.value);
    const fill = () => {
      if (!targetUsable(generation) || expectedBoxes.some((el, i) => el.value !== expectedValues[i])) {
        pendingCode = null; hide();
        measure('fill', { outcome: 'cancelled', reason: 'stale_target' });
        return 'cancelled';
      }
      const boxes = Array.isArray(otpTarget) ? otpTarget : [otpTarget];
      const mismatch = boxes.length > 1 ? boxes.length !== r.code.length : boxes[0].maxLength > 0 && boxes[0].maxLength < r.code.length;
      if (mismatch || !AF.fillOtp(otpTarget, r.code, { validate: validateField(activePoll?.snapshot, true) })) {
        measure('fill', { source: r.source, outcome: 'failed', reason: mismatch ? 'length_mismatch' : 'value_rejected', durationMs: performance.now() - otpDetectedAt });
        toast(mismatch ? 'Code length does not match this box. Enter it manually.' : 'This page did not keep the code. Enter it manually.');
        return 'failed';
      }
      rememberUsed(r.code);
      track('codes');
      measure('fill', { source: r.source, outcome: 'filled', durationMs: performance.now() - otpDetectedAt });
      pendingCode = null;
      toast(`Filled code from ${sourceName}`);
      return 'filled';
    };
    // A ranking hint is not permission: old helpers without an explicit grant fail closed.
    if ((r.autoFill === true || r.unlocked === true) && location.protocol === 'https:') {
      return fill();
    }
    return 'failed'; // Manual codes are disclosed only by the trusted review broker.
  }

  async function pollCode(manual = false) {
    if (!targetUsable() || !targetEmpty()) return;
    if (location.protocol !== 'https:' || location.port) return;
    if (activePoll) {
      if (!manual || activePoll.manual) return;
      stopPolling();
    }
    const session = { id: pollPrefix + '-' + (++pollSerial), manual };
    activePoll = session;
    otpPolling = true;
    // Wait up to 10 min, but only while this tab is visible; coming back to the tab or clicking the box re-arms it.
    const deadline = Date.now() + 10 * 60_000;
    const pollGeneration = targetGeneration;
    measure('fill', { outcome: 'started' });
    let failures = 0;
    if (!manual) showCodeReview();
    try {
      while (activePoll === session && otpTarget && Date.now() < deadline && !document.hidden) {
        const started = Date.now();
        const generation = targetGeneration;
        const boxes = Array.isArray(otpTarget) ? [...otpTarget] : [otpTarget];
        const values = boxes.map(el => el.value);
        const r = await requestCodeOnce(session, manual ? 0 : 20).catch(() => ({ ok: false, reason: 'helper-offline' }));
        if (activePoll !== session || !targetUsable(generation) || !snapshotValid(session.snapshot) || boxes.some((el, i) => el.value !== values[i])) {
          measure('fill', { outcome: 'cancelled', reason: 'stale_target' });
          return;
        }
        if (r && !r.ok) {
          measure('fill', { outcome: 'error', reason: 'unavailable', durationMs: performance.now() - otpDetectedAt });
          if (manual) {
            toast(r.reason === 'helper-offline' ? 'Autofill helper is not running' : 'Open Quick Fill settings for setup and connection help');
            return;
          }
          if (['no-token', 'bad-token', 'invalid-site'].includes(r.reason)) return;
          // A restart or brief connection failure must not permanently disarm a form.
          await new Promise(resolve => setTimeout(resolve, Math.min(8000, 1000 * 2 ** Math.min(failures++, 3))));
          continue;
        }
        failures = 0;
        if (r?.found || (manual && r?.reviewId)) {
          const outcome = deliver(r, generation);
          if (outcome === 'confirmation') await openReview(r.reviewId);
          if (outcome !== 'used') return;
        }
        if (manual || r?.manualOnly) return;
        // the helper normally holds the request open; if it answered fast with nothing, don't spin
        const elapsed = Date.now() - started;
        if (elapsed < 1000) await new Promise((res) => setTimeout(res, 1000 - elapsed));
      }
      if (otpTarget && !document.hidden && Date.now() >= deadline) measure('fill', { outcome: 'timeout', durationMs: performance.now() - otpDetectedAt });
    } finally {
      if (activePoll === session) { activePoll = null; otpPolling = false; }
      // A replacement target detected during a pending lookup needs its own request.
      if (otpTarget && settings.autoOtp && !document.hidden && targetUsable() && !pendingCode) {
        const boxes = Array.isArray(otpTarget) ? otpTarget : [otpTarget];
        if (boxes.every(el => !el.value) && Date.now() < deadline && targetGeneration !== pollGeneration) setTimeout(rearm, 0);
      }
    }
  }

  const rearm = () => { if (otpTarget && settings && settings.autoOtp && targetEmpty() && !pendingCode) pollCode(); };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { targetGeneration++; stopPolling(); hide(); /* A manual snapshot survives only for trusted review; commit revalidates it. */ }
    else {
      if (pendingCode && manualSnapshot?.kind === 'code' && snapshotValid(manualSnapshot)) showCodeReview();
      schedule(); rearm();
    }
  });
  function settingsChanged() {
    // Stop any pending disclosure before requesting the new settings.
    const revision = ++settingsRevision;
    targetGeneration++;
    stopPolling();
    clearReview();
    hide();
    chipShown = false;
    autoAttempts = new WeakMap();
    modelLabels = new WeakMap();
    items = [];
    failedBatch = '';
    if (settings) settings = { ...settings, disabledHosts: [host], autoOtp: false, profileMode: 'off', useLocalModel: false };
    loadState().then(async () => {
      if (revision !== settingsRevision || settings.disabledHosts.includes(host) || host === 'mail.google.com') return;
      await scan();
      rearm();
    }).catch(() => {});
  }
  document.addEventListener('focusin', (e) => {
    schedule();
    const boxes = Array.isArray(otpTarget) ? otpTarget : [otpTarget];
    if (otpTarget && boxes.includes(e.target) && !boxes.every((b) => b.value)) rearm();
  }, true);
  document.addEventListener('input', event => {
    if (event?.isTrusted && otpPolling && !targetEmpty()) { stopPolling(); hide(); }
    else if (!otpPolling && targetEmpty()) rearm();
  }, true);
  window.addEventListener?.('pagehide', stopPolling);
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button,a,input[type="button"],input[type="submit"],[role="button"]');
    if (!button || !/\bresend\b|\bsend\s+(?:a\s+)?(?:new\s+|another\s+)?(?:verification\s+)?code\b/i.test([button.textContent, button.getAttribute('aria-label'), button.value].filter(Boolean).join(' '))) return;
    if (!otpTarget) return;
    clearReview(true); targetGeneration++; stopPolling(); hide();
    otpSince = Date.now() - 1000;
    otpDetectedAt = performance.now();
    setTimeout(() => { schedule(); rearm(); }, 0);
  }, true);
  window.addEventListener?.('pageshow', () => { schedule(); rearm(); });

  // ---------- messages from popup / hotkey ----------
  const onMessage = (msg, sender) => {
    if (sender?.id !== api.runtime.id) return;
    if (msg.type === 'settingsChanged') { settingsChanged(); return Promise.resolve({ ok: true }); }
    if (msg.type === 'profileChanged') {
      profileRevision++;
      if (automaticProfileAllowed()) { autoAttempts = new WeakMap(); schedule(); }
      return Promise.resolve({ ok: true });
    }
    if (msg.type === 'fillNow' || msg.type === 'getCodeNow') failedBatch = '';
    if (msg.type === 'checkUnlockTarget') return checkUnlockTarget(msg);
    if (msg.type === 'reviewClosed') {
      if (msg.documentId === documentId && msg.snapshotId === manualSnapshot?.id && msg.reviewId === pendingCode?.reviewId) {
        manualSnapshot = null; pendingCode = null; hide(); rearm();
      }
      return Promise.resolve({ ok: true });
    }
    if (msg.type === 'commitReview') {
      const snapshot = manualSnapshot;
      if (msg.documentId !== documentId || msg.snapshotId !== snapshot?.id || msg.origin !== location.origin || pendingCode?.reviewId !== msg.reviewId || !snapshotValid(snapshot)) return Promise.resolve({ ok: false, reason: 'stale-target' });
      if (msg.kind === 'profile' && snapshot.kind === 'profile' && profileEnabled()) {
        return api.runtime.sendMessage({ type: 'redeemProfile', reviewId: msg.reviewId, documentId, snapshotId: snapshot.id }).then(r => {
          if (!r?.ok || manualSnapshot !== snapshot || !profileEnabled() || !snapshotValid(snapshot)) return { ok: false, reason: 'stale-target' };
          manualSnapshot = null; pendingCode = null; hide();
          const n = AF.fillProfileValues(snapshot.targets, r.values, { validate: validateField(snapshot) });
          track('fields', n);
          return { ok: n > 0, filled: n, reason: n ? undefined : 'value-rejected' };
        });
      }
      manualSnapshot = null; pendingCode = null; hide();
      if (msg.kind === 'code' && snapshot.kind === 'code') {
        const target = snapshot.targets.map(t => t.el);
        const n = AF.fillOtp(target.length === 1 ? target[0] : target, msg.code, { validate: validateField(snapshot) });
        if (n) { rememberUsed(msg.code); track('codes'); measure('fill', { source: msg.source, outcome: 'filled', durationMs: performance.now() - otpDetectedAt }); }
        else measure('fill', { source: msg.source, outcome: 'failed', reason: 'value_rejected' });
        return Promise.resolve({ ok: !!n, reason: n ? undefined : 'value-rejected' });
      }
      return Promise.resolve({ ok: false, reason: 'stale-target' });
    }
    if (!settings) return;
    if (msg.type === 'fillNow') {
      return scan().then(async () => {
        if (settings.disabledHosts.includes(host)) return { ok: false, reason: 'disabled' };
        if (items.length && settings.profileMode !== 'off') {
          const result = await reviewProfile();
          if (result.ok || result.reason !== 'no-fields') return result;
        }
        if (otpTarget) { if (pendingCode?.reviewId) openReview(pendingCode.reviewId); else pollCode(true); return { ok: true }; }
        toast('No fillable fields found');
        return { ok: false, reason: 'no-fields' };
      });
    }
    if (msg.type === 'getCodeNow') {
      return scan().then(() => {
        if (pendingCode?.reviewId && snapshotValid(manualSnapshot)) { openReview(pendingCode.reviewId); return { ok: true }; }
        if (!otpTarget) { toast('No code box on this page'); return { ok: false, reason: 'no-code-box' }; }
        if (!targetEmpty()) { toast('Clear the code box before requesting another code'); return { ok: false, reason: 'code-not-empty' }; }
        otpSince = Date.now() - LOOKBACK_MS;
        pollCode(true);
        return { ok: true };
      });
    }
    if (msg.type === 'status') return Promise.resolve({ fields: items.length, otp: !!otpTarget, host });
  };
  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const answer = onMessage(msg, sender);
    if (globalThis.browser || !answer?.then) return answer;
    answer.then(sendResponse, () => sendResponse({ ok: false, reason: 'unavailable' }));
    return true;
  });

  // ---------- boot ----------
  let lastScan = 0;
  const recentScans = [];
  function schedule() {
    if (scanScheduled) return;
    const now = Date.now();
    while (recentScans.length && now - recentScans[0] > 2000) recentScans.shift();
    // WebKit can defer even a zero-delay timer after inactivity. Discover the
    // first field in this turn, keeping the existing backoff for busy pages.
    const burst = recentScans.length >= 3 && now - lastScan <= 120;
    const delay = recentScans.length >= 8 ? 500 : burst ? 30 : 0;
    scanScheduled = true;
    const run = () => {
      scanScheduled = false;
      lastScan = Date.now();
      recentScans.push(lastScan);
      scan().catch((e) => console.debug('[quickfill] scan failed', e));
    };
    if (delay) setTimeout(run, delay);
    else queueMicrotask(run);
  }
  // Only react when form fields actually show up; ordinary page churn (feeds, tickers, animations) costs nothing.
  const FIELD_SEL = 'input,select,textarea,form';
  function onMutations(muts) {
    for (const m of muts) {
      if (m.type === 'attributes') {
        const n = m.target;
        if (n.matches(FIELD_SEL) || n.querySelector(FIELD_SEL) || n.shadowRoot) return schedule();
      }
      for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
        if (n.nodeType === 1 && (n.matches(FIELD_SEL) || n.querySelector(FIELD_SEL))) return schedule();
      }
    }
  }
  function watchRoot(root) {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    new MutationObserver(onMutations).observe(root, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['autocomplete', 'name', 'id', 'placeholder', 'aria-label', 'maxlength', 'type', 'disabled', 'readonly', 'hidden', 'style', 'class', 'aria-hidden'] });
  }
  function discoveryTick() {
    if (!document.hidden) { schedule(); rearm(); }
    // Also discovers an open shadow root attached to an existing host (not a DOM mutation).
    setTimeout(discoveryTick, document.hidden ? 10000 : 1200);
  }

  async function boot(attempt = 0) {
    try { await loadState(); }
    catch {
      setTimeout(() => boot(attempt + 1), Math.min(8000, 1000 * 2 ** Math.min(attempt, 3)));
      return;
    }
    schedule();
    watchRoot(document.documentElement);
    setTimeout(discoveryTick, 1200);
  }
  boot();
})();
