// Field classification + filling. Pure DOM logic, no extension APIs, so it is testable in any browser.
(function (root) {
  const AC_MAP = {
    'given-name': 'firstName', 'family-name': 'lastName', name: 'fullName', email: 'email',
    username: 'username', tel: 'phone', 'tel-national': 'phone', 'street-address': 'street',
    'address-line1': 'street', 'address-line2': 'address2', 'address-level2': 'city',
    'address-level1': 'state', 'postal-code': 'zip', country: 'country', 'country-name': 'country',
    organization: 'company', bday: 'dob', 'bday-day': 'dobDay', 'bday-month': 'dobMonth',
    'bday-year': 'dobYear', 'one-time-code': 'otp', 'new-password': 'password', 'current-password': 'password',
  };

  // [label, regex over normalized text, weight]
  const RULES = [
    ['email', /\be ?mail\b/, 3],
    ['firstName', /\b(first|given|fore) ?name\b|\bfname\b|\bfirst\b/, 3],
    ['lastName', /\b(last|family|sur) ?name\b|\blname\b|\bsurname\b/, 3],
    ['fullName', /\bfull ?name\b|\byour name\b|^name$|\bname\b/, 2],
    ['username', /\buser ?name\b|\blogin\b|\bhandle\b|\bnick ?name\b|\bscreen ?name\b/, 3],
    ['phone', /\b(phone|mobile|cell|telephone|tel)\b/, 3],
    ['street', /\bstreet\b|\baddress ?(line ?)?1?\b|\baddr\b/, 2.5],
    ['address2', /\baddress ?(line ?)?2\b|\bapt\b|\bapartment\b|\bsuite\b|\bunit\b/, 3],
    ['city', /\bcity\b|\btown\b|\blocality\b/, 3],
    ['state', /\bstate\b|\bprovince\b|\bregion\b|\bcounty\b/, 3],
    ['zip', /\bzip\b|\bpostal\b|\bpost ?code\b|\bpostcode\b/, 3],
    ['country', /\bcountry\b/, 3],
    ['company', /\bcompany\b|\borgani[sz]ation\b|\bemployer\b|\bbusiness\b/, 3],
    ['dob', /\bbirth ?date\b|\bdate of birth\b|\bdob\b|\bbirthday\b/, 3],
    ['otp', /\botp\b|\btotp\b|\b(verification|verify|security|auth|authentication|confirmation|passcode|sms|2fa|mfa|one ?time)\b.*\b(code|pin)\b|\bcode\b/, 3],
  ];
  const NEGATIVE = {
    otp: /\b(promo|coupon|discount|zip|postal|post|referral|invite|gift|voucher|area|country|dial|zip ?code|captcha|card|cvv|cvc|security ?number)\b/,
    street: /\be ?mail\b|\bip\b|\bweb\b/,
    fullName: /\buser|\bcompany|\bbusiness|\bcard|\bfile|\bmiddle/,
    state: /\bstatement|\breal ?estate/,
    phone: /\bcountry|\barea/,
  };
  const OTP_FIELD_NAME = /^(?:(?:enter|confirm) )?(?:(?:the|your) )?(?:(?:e ?mail|login|sign in|one time|temporary|verification|security) pin|e ?mail (?:verification |security )?code|(?:verification|authentication|sign in|login) code)(?:$| (?:sent|from|we sent)\b)/;
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'range', 'color']);
  const PROFILE_LABELS = ['email', 'firstName', 'lastName', 'fullName', 'username', 'phone', 'street', 'address2', 'city', 'state', 'zip', 'country', 'company', 'dob', 'dobDay', 'dobMonth', 'dobYear'];
  const SAFE_LABELS = new Set(['email', 'firstName', 'lastName', 'fullName']);

  const norm = (s) =>
    String(s || '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_\-.:[\]()/]+/g, ' ')
      .replace(/[^a-zA-Z0-9 ]+/g, ' ')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  function labelText(el) {
    const parts = [];
    if (el.labels) for (const l of el.labels) parts.push(l.textContent);
    const by = el.getAttribute && el.getAttribute('aria-labelledby');
    if (by) for (const id of by.split(/\s+/)) {
      const n = el.ownerDocument.getElementById(id);
      if (n) parts.push(n.textContent);
    }
    return parts.join(' ').slice(0, 120);
  }

  function describe(el) {
    return {
      name: el.getAttribute('name') || '',
      idAttr: el.id || '',
      placeholder: el.getAttribute('placeholder') || '',
      label: labelText(el),
      aria: el.getAttribute('aria-label') || '',
      type: (el.getAttribute('type') || el.tagName).toLowerCase(),
      autocomplete: (el.getAttribute('autocomplete') || '').toLowerCase(),
      maxlength: el.maxLength > 0 ? el.maxLength : 0,
      inputmode: el.getAttribute('inputmode') || '',
    };
  }

  function signature(d) {
    return [d.name, d.idAttr, d.placeholder, d.label, d.aria, d.type, d.autocomplete].map(norm).join('|');
  }

  function classifyDescriptor(d) {
    const acTokens = d.autocomplete.split(/\s+/).filter(Boolean);
    for (const t of acTokens.reverse()) if (AC_MAP[t]) return { label: AC_MAP[t], score: 10 };
    // A portal may call the same control an email code, login PIN or temporary
    // PIN. A specific label wins over generic email and username keywords.
    const names = [d.name, d.idAttr, d.placeholder, d.label, d.aria];
    const text = norm(names.join(' '));
    if (/\b(?:pin|code)\b/.test(text) && /^(?:text|input|password|number|tel|search)$/.test(d.type) &&
        !NEGATIVE.otp.test(text) && !/\b(?:atm|sim|device|voicemail)\b/.test(text) &&
        names.some(name => OTP_FIELD_NAME.test(norm(name)))) {
      return { label: 'otp', score: 9 };
    }
    if (d.type === 'password') return { label: 'password', score: 10 };

    const scores = {};
    for (const [label, re, w] of RULES) {
      if (re.test(text) && !(NEGATIVE[label] && NEGATIVE[label].test(text))) scores[label] = (scores[label] || 0) + w;
    }
    if (d.type === 'email') scores.email = (scores.email || 0) + 4;
    if (d.type === 'tel') scores.phone = (scores.phone || 0) + 4;
    if (d.type === 'date' && scores.dob) scores.dob += 2;
    if (scores.otp && d.maxlength >= 4 && d.maxlength <= 8) scores.otp += 1.5;
    if (scores.otp && /numeric|decimal/.test(d.inputmode)) scores.otp += 1;
    if (d.type === 'select') {
      // bare day / month / year selects (birthday pickers), but not card expiry
      const bare = !/exp|card|cc/.test(text);
      if (bare && /\bday\b|\bdd\b/.test(text)) scores.dobDay = 3;
      if (bare && /\bmonth\b|\bmm\b/.test(text)) scores.dobMonth = 3;
      if (bare && /\byear\b|\byyyy\b/.test(text)) scores.dobYear = 3;
    }
    if (/birth|dob|bday/.test(text)) {
      if (/\bday\b|\bdd\b/.test(text)) scores.dobDay = 5;
      if (/\bmonth\b|\bmm\b/.test(text)) scores.dobMonth = 5;
      if (/\byear\b|\byyyy\b/.test(text)) scores.dobYear = 5;
    }
    // "email address" should not also read as a street address
    if (scores.email && scores.street) delete scores.street;
    if (scores.firstName || scores.lastName) delete scores.fullName;

    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    if (!ranked.length || ranked[0][1] < 2) return { label: 'unknown', score: 0 };
    if (ranked[1] && ranked[0][1] - ranked[1][1] < 1) return { label: 'unknown', score: 0, ambiguous: true };
    return { label: ranked[0][0], score: ranked[0][1] };
  }

  function isVisible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const win = el.ownerDocument.defaultView;
    const s = win.getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) < 0.05) return false;
    if (r.right < 0 || r.bottom + win.scrollY < 0 || r.left > win.innerWidth + 50) return false; // parked off-screen
    if (el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return false;
    if (el.closest('[aria-hidden="true"],[hidden],[inert]')) return false;
    return true;
  }

  // Automatic writes need a visible target even inside an open shadow tree.
  function onScreen(el) {
    const doc = el.ownerDocument, win = doc.defaultView;
    if (doc.hidden || !doc.hasFocus() || !isVisible(el)) return false;
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left), right = Math.min(win.innerWidth, r.right);
    const top = Math.max(0, r.top), bottom = Math.min(win.innerHeight, r.bottom);
    if (right - left < 4 || bottom - top < 4) return false;
    let opacity = 1;
    const visited = new Set();
    const shadowHost = node => node.getRootNode() instanceof win.ShadowRoot ? node.getRootNode().host : null;
    for (let node = el; node; node = node.assignedSlot || node.parentElement || shadowHost(node)) {
      if (visited.has(node)) return false;
      visited.add(node);
      opacity *= Number(win.getComputedStyle(node).opacity);
      if (opacity < 0.05 || node.matches('[aria-hidden="true"],[hidden],[inert]')) return false;
    }
    // Clipping or an opaque overlay can hide even a field with a normal rect.
    const x = (left + right) / 2, y = (top + bottom) / 2;
    for (let node = el; node; node = shadowHost(node)) {
      const tree = node.getRootNode();
      if (tree.elementFromPoint && tree.elementFromPoint(x, y) !== node) return false;
    }
    return true;
  }

  function collectFields(doc, onRoot) {
    const out = [];
    const visit = (rootNode) => {
      if (rootNode !== doc) onRoot?.(rootNode);
      for (const el of rootNode.querySelectorAll('input, select, textarea')) {
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (SKIP_TYPES.has(type) || el.disabled || el.readOnly) continue;
        if (el.tagName === 'TEXTAREA') continue;
        if (isVisible(el)) out.push(el);
      }
      for (const host of rootNode.querySelectorAll('*')) if (host.shadowRoot) visit(host.shadowRoot);
    };
    visit(doc);
    // Grids of single-letter inputs make split-code grouping quadratic.
    // Skip the whole form instead of selecting an ambiguous subset.
    if (out.length > 128 && out.filter(el => el.maxLength === 1).length > 128) return [];
    return out;
  }

  // Groups of 4-8 single-character boxes ("split" code inputs).
  function findSplitGroups(fields) {
    const singles = fields.filter((el) => el.tagName === 'INPUT' && el.maxLength === 1 && /^(text|tel|number|password|)$/.test((el.getAttribute('type') || '').toLowerCase()));
    const groups = [];
    const used = new Set();
    for (const el of singles) {
      if (used.has(el)) continue;
      let anc = el.parentElement;
      for (let i = 0; anc && i < 4; i++, anc = anc.parentElement) {
        const inside = singles.filter((s) => anc.contains(s));
        if (inside.length >= 4 && inside.length <= 8) {
          inside.forEach((s) => used.add(s));
          groups.push(inside);
          break;
        }
        if (inside.length > 8) break;
      }
    }
    return groups;
  }

  // ---- filling ----
  function setNative(el, value) {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
  }
  function fire(el, names) {
    for (const n of names) {
      const ev = n === 'input' ? new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: el.value }) : new Event(n, { bubbles: true, composed: true });
      el.dispatchEvent(ev);
    }
  }
  function fillText(el, value, validate = () => true) {
    el.focus({ preventScroll: true });
    if (!el.isConnected || el.disabled || el.readOnly || !validate(el)) return false;
    setNative(el, value);
    fire(el, ['input', 'change']);
    el.blur();
    return true;
  }

  const COUNTRY_ALIASES = [
    ['us', 'usa', 'united states', 'united states of america'],
    ['gb', 'uk', 'united kingdom', 'great britain'],
    ['ca', 'canada'], ['au', 'australia'], ['de', 'germany', 'deutschland'], ['fr', 'france'], ['in', 'india'],
  ];
  function sameValue(a, b) {
    a = norm(a); b = norm(b);
    if (!a || !b) return false;
    if (a === b) return true;
    return COUNTRY_ALIASES.some((g) => g.includes(a) && g.includes(b));
  }
  function fillSelect(el, value, validate = () => true) {
    const opts = [...el.options];
    let hit = opts.find((o) => sameValue(o.value, value) || sameValue(o.textContent, value));
    if (!hit && /^\d+$/.test(String(value))) hit = opts.find((o) => Number(o.value) === Number(value) || Number(o.textContent) === Number(value));
    if (!hit) hit = opts.find((o) => o.value && norm(o.textContent).startsWith(norm(value)) && norm(value).length >= 3);
    if (!hit) return false;
    el.focus({ preventScroll: true });
    if (!el.isConnected || el.disabled || !validate(el)) return false;
    setNative(el, hit.value);
    fire(el, ['input', 'change']);
    el.blur();
    return true;
  }

  function formatDob(profile, d) {
    const [y, m, day] = String(profile.dob || '').split('-');
    if (!y || !m || !day) return '';
    if (d.type === 'date') return `${y}-${m}-${day}`;
    const ph = (d.placeholder || '').toLowerCase();
    if (/dd.?mm/.test(ph)) return `${day}/${m}/${y}`;
    if (/yyyy.?mm/.test(ph)) return `${y}-${m}-${day}`;
    return `${m}/${day}/${y}`;
  }

  function valueFor(label, profile, ctx, d) {
    switch (label) {
      case 'email': {
        const e = profile.email || '';
        if (ctx.plusAddress && ctx.brand && e.includes('@') && !e.split('@')[0].includes('+')) {
          const [l, dom] = e.split('@');
          return `${l}+${ctx.brand}@${dom}`;
        }
        return e;
      }
      case 'fullName': return [profile.firstName, profile.lastName].filter(Boolean).join(' ');
      case 'phone': {
        const p = profile.phone || '';
        return d.maxlength && d.maxlength <= 10 ? p.replace(/\D/g, '').slice(-10) : p;
      }
      case 'dob': return formatDob(profile, d);
      case 'dobDay': return String((profile.dob || '').split('-')[2] || '').replace(/^0/, '');
      case 'dobMonth': return String((profile.dob || '').split('-')[1] || '').replace(/^0/, '');
      case 'dobYear': return (profile.dob || '').split('-')[0] || '';
      default: return profile[label] || '';
    }
  }

  function fillProfileValues(targets, values, { validate = () => true } = {}) {
    let n = 0;
    const ready = el => !el.value && validate(el);
    for (const { index, value } of values) {
      const el = targets[index]?.el;
      if (!el || typeof value !== 'string' || !value) continue;
      if (!el.isConnected || el.disabled || el.readOnly || !isVisible(el)) continue;
      if (!ready(el)) continue;
      if (el.tagName === 'SELECT') { if (fillSelect(el, value, ready)) n++; }
      else { if (fillText(el, value, ready) && el.value === value) n++; }
    }
    return n;
  }

  function fillOtp(target, code, { validate = () => true } = {}) {
    const boxes = Array.isArray(target) ? target : [target];
    if (!/^(?:[A-Za-z0-9]{4,8}|\d{9})$/.test(code) || boxes.some(el => !el || !el.isConnected || el.disabled || el.readOnly || el.value)) return false;
    if (boxes.length > 1 && boxes.length !== code.length) return false;
    if (boxes.length === 1 && boxes[0].maxLength > 0 && boxes[0].maxLength < code.length) return false;
    // A browser or site can populate an empty field synchronously during focus or key events.
    const ready = (el, value = '') => el.isConnected && !el.disabled && !el.readOnly && el.value === value && validate(el, value);
    if (boxes.length === 1) {
      const el = boxes[0];
      return fillText(el, code, ready) && el.value === code;
    }
    const chars = [...code].slice(0, boxes.length);
    for (const [i, ch] of chars.entries()) {
      const el = boxes[i];
      el.focus({ preventScroll: true });
      for (const type of ['keydown', 'keypress']) {
        if (!ready(el)) return false;
        el.dispatchEvent(new KeyboardEvent(type, { key: ch, bubbles: true, composed: true }));
      }
      if (!ready(el)) return false;
      setNative(el, ch);
      fire(el, ['input', 'change']);
      if (ready(el, ch)) el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true, composed: true }));
    }
    return boxes.map(el => el.value).join('') === code;
  }

  // Strong password in Apple's style (three 6-char groups, e.g. "hunxob-wupxo1-kyjduV"): ~95 bits, no look-alike chars.
  function generatePassword(maxLength = 0) {
    const lower = 'abcdefghjkmnpqrstuvwxyz', upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789';
    const rnd = (n) => { // unbiased random int in [0,n)
      const b = new Uint32Array(1);
      const limit = Math.floor(2 ** 32 / n) * n;
      do crypto.getRandomValues(b); while (b[0] >= limit);
      return b[0] % n;
    };
    const pick = (set) => set[rnd(set.length)];
    const all = lower + upper + digits;
    const length = maxLength > 0 && maxLength < 20 ? Math.max(8, Math.min(18, maxLength)) : 18;
    const chars = Array.from({ length }, () => pick(all));
    // guarantee at least one of each class, in random distinct positions
    const pos = [];
    while (pos.length < 3) { const i = rnd(length); if (!pos.includes(i)) pos.push(i); }
    chars[pos[0]] = pick(lower); chars[pos[1]] = pick(upper); chars[pos[2]] = pick(digits);
    if (maxLength > 0 && maxLength < 20) return chars.join('').slice(0, Math.max(8, maxLength)); // strict length limits: drop hyphens
    return `${chars.slice(0, 6).join('')}-${chars.slice(6, 12).join('')}-${chars.slice(12).join('')}`;
  }

  // Fills every visible new-password / confirm box with the same value. Never touches "current-password" fields.
  function fillPasswords(inputs, password, { validate = () => true } = {}) {
    let n = 0;
    const ready = el => el.type === 'password' && !el.value && !el.autocomplete.toLowerCase().includes('current-password')
      && (el.maxLength <= 0 || el.maxLength >= password.length) && isVisible(el) && validate(el);
    for (const el of inputs) {
      if (ready(el) && fillText(el, password, ready) && el.value === password) n++;
    }
    return n;
  }

  const AF = { generatePassword, fillPasswords, AC_MAP, PROFILE_LABELS, SAFE_LABELS, norm, describe, signature, classifyDescriptor, isVisible, onScreen, collectFields, findSplitGroups, fillProfileValues, valueFor, fillOtp, fillText };
  if (typeof module !== 'undefined' && module.exports) module.exports = AF;
  root.AF = AF;
})(typeof globalThis !== 'undefined' ? globalThis : this);
