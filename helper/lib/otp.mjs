// Look for a value and the words that label that value in the same message.
// Digits alone (including grouped digits and reference prefixes) are insufficient.
export const AUTH_INTENT = /(?:\b(?:verification|verify|passcode|otp|temporary pin|one[- ]time|two[- ]factor|2fa|mfa|sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in|authenticat\w*|security code|password reset|c[oó]digo de (?:verificaci[oó]n|verifica[cç][aã]o|seguridad|seguran[cç]a|acesso)|code de v[ée]rification|codice di (?:verifica|sicurezza)|best[aä]tigungscode|sicherheitscode|verifizierungscode|anmeldecode|einmalcode|verificatiecode|beveiligingscode)\b|(?:認証|確認)コード|ワンタイムパスワード|验证码|驗證碼|动态码|一次性密码|인증 ?(?:번호|코드)|보안 ?코드)/i;

const LABEL_END = /(?:\b(?:otp|(?:one[- ]time|verification|login|sign[- ]in) pin|pass\s?code|one[- ]time password|(?:verification|security|authentication|confirmation|sign[- ]?in|log[- ]?in|one[- ]time|password reset|2fa|mfa) (?:code|token)|code de (?:v[ée]rification|s[ée]curit[ée])|c[oó]digo de (?:verificaci[oó]n|verifica[cç][aã]o|seguridad|seguran[cç]a|acesso)|codice di (?:verifica|sicurezza)|best[aä]tigungscode|sicherheitscode|verifizierungscode|anmeldecode|einmalcode|verificatiecode|beveiligingscode)(?=[\s(:=–—-]|$)\s*(?:\(otp\)\s*)?(?:(?:is|est|es|[eéè]|ist|lautet)\s*)?|(?:(?:認証|確認)コード|ワンタイムパスワード|验证码|驗證碼|动态码|一次性密码|인증 ?(?:번호|코드)|보안 ?코드)(?:\s*(?:は|为|為|是|는|은))?)\s*[:=–—-]?\s*$/i;
// Generic labels need a possessive or a stand-alone heading. "Use code" in
// an advertisement and an arbitrary word ending in "code" do not qualify.
const GENERIC_LABEL = /(?:^|[\n.!?:]\s*|\byour (?:[\p{L}-]+ ){0,2})code\b\s*(?:is\s*)?[:=–—-]?\s*$/iu;
const REVERSE_LABEL = /^\s+(?:is (?:your|the)|es tu|[eé] o seu|est votre|ist Ihr|è il tuo|is uw)\s+(?:[\p{L}\d-]+\s+){0,4}(?:code|c[oó]digo(?: de (?:verificaci[oó]n|verifica[cç][aã]o|seguridad|seguran[cç]a))?|codice(?: di (?:verifica|sicurezza))?|best[aä]tigungscode|sicherheitscode|verifizierungscode|anmeldecode|verificatiecode|otp|pin|passcode|one[- ]time password)\b/iu;
const otherNoun = String.raw`\b(?:zip|postal|post|area|country|promo(?:tional)?|coupon|voucher|discount|referral|gift|booking|reservation|tracking|order|ticket|case|invoice|reference|card(?: ending(?: in)?)?|device|atm|sim|voicemail|error|product|color|colour|dress|door|pickup|delivery|flight|payment|refund|reward)`;
const OTHER_USE = new RegExp(otherNoun + String.raw`\b`, 'i');
const OTHER_LABEL = new RegExp(otherNoun + String.raw`(?:[ -](?:confirmation|reference|security|access|number|code|pin|id|no\.?)){0,3}\s*(?:is\s*)?[:#=-]?\s*$`, 'i');
const EXPIRED = /\b(?:expired|previous|old|example|sample|invalid)\s+(?:[\w-]+\s+){0,3}(?:code|otp|pin|password)\b\s*(?:is|was)?\s*[:=-]?\s*$/i;

function* tokens(text) {
  for (const match of text.matchAll(/\b(?:\d{9}|\d{4}[- ]\d{4}|\d{3}[- ]\d{3}|[a-z\d]{4,8})\b/gi)) {
    if (!/\d/.test(match[0])) continue;
    const before = text.slice(Math.max(0, match.index - 180), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 120);
    const googlePrefix = /\bG-$/.test(before) && /^\d{6}$/.test(match[0]);
    if ((!googlePrefix && /[-/.@#]$/.test(before)) || /^[-/@]|^\.\d/.test(after)) continue;
    // Reject grouped numbers that continue another numeric sequence (phone or card numbers).
    if (/[ -]/.test(match[0]) && (/\d[ -]$/.test(before) || /^[ -]\d/.test(after))) continue;
    if (/[$£€]\s*$/.test(before) || /^\s*(?:%|(?:minutes?|seconds?|hours?|days?)\b)/i.test(after)) continue;
    const reverse = REVERSE_LABEL.exec(after);
    if (reverse && OTHER_USE.test(reverse[0])) continue;
    const labelBefore = googlePrefix ? before.slice(0, -2) : before;
    if (OTHER_LABEL.test(labelBefore) || EXPIRED.test(labelBefore)) continue;
    if (/^\s+(?:(?:has|is|was)\s+)?(?:expired|invalid)\b|^\s+(?:at checkout|for (?:a discount|\d+% off))\b/i.test(after)) continue;
    yield { code: match[0].replace(/[ -]/g, ''), before: labelBefore, after, googlePrefix };
  }
}

const REVIEW = 1;
const EXPLICIT = 2;

function evidence({ code, before, after, googlePrefix }) {
  // Some application portals email a nine-digit temporary PIN. Ordinary
  // student IDs and account numbers can be the same length.
  if (code.length === 9) {
    const sentence = before.split(/[.!?\n]/).pop() + ' ' + after.split(/[.!?\n]/)[0];
    if (/\b(?:card|device|atm|sim|voicemail|expired|invalid|example|sample)\b/i.test(sentence)) return 0;
    const pinBefore = /\b(?:temporary|one[- ]time) pin\s*(?:is\s*)?[:=-]?\s*$/i.test(before);
    const pinAfter = /^\s+is your (?:temporary|one[- ]time) pin\b/i.test(after);
    return pinBefore || pinAfter ? REVIEW : 0;
  }
  const namedSite = /\b(?:verification|sign[- ]in|login|one[- ]time) code for ([\p{L}][\p{L}'’-]*(?: [\p{L}][\p{L}'’-]*){0,3}) is\s*[:=-]?\s*$/iu.exec(before);
  if (namedSite) {
    const prefix = before.slice(0, namedSite.index).split(/[.!?\n]/).pop();
    if (OTHER_USE.test(namedSite[1]) || /\b(?:expired|previous|old|example|sample|invalid)\b/i.test(prefix)) return 0;
    return REVIEW;
  }
  if (LABEL_END.test(before) || BRANDED_LABEL.test(before)) return EXPLICIT;
  const reverse = REVERSE_LABEL.exec(after);
  if (reverse) return LABEL_END.test(reverse[0]) || BRANDED_LABEL.test(reverse[0]) ? EXPLICIT : REVIEW;
  if (googlePrefix && !before.trim() && !after.trim()) return REVIEW;
  if (/\b(?:use|type|enter|input)(?: (?:the )?code)?\s*$/i.test(before) && /^\s+to\s+(?:sign[- ]?in|log[- ]?in|verify|authenticate|confirm (?:your |the )?(?:login|identity|account))\b/i.test(after)) return EXPLICIT;
  if (/\b(?:to sign[- ]?in|to log[- ]?in|to verify your (?:account|identity)),?\s+(?:enter|use|type)\s*$/i.test(before)) return EXPLICIT;
  if (/\b(?:pin|code|passcode|otp) (?:to sign[- ]?in|to log[- ]?in|to verify your (?:account|identity))\s*:\s*$/i.test(before)) return EXPLICIT;
  if (GENERIC_LABEL.test(before) || /\bpin\s*(?:is\s*)?[:=–—-]?\s*$/i.test(before)) return REVIEW;
  // Direct Gmail preserves subject and body on separate lines.
  if (/\b(?:verification|login|one[- ]time) code\s*\n\s*[\p{L}-]+ code\s*:\s*$/iu.test(before)) return REVIEW;
  // Some email templates put instructions between the heading and the value.
  if (/\b(?:verification|security|one[- ]time) code below\b[^\d.!?]{0,150}[.!?]?\s*$/i.test(before)) return REVIEW;
  return 0;
}

// Mail templates often use nonbreaking hyphens and full-width colons in labels.
// Preserve newlines used by heading rules and keep alphanumeric codes verbatim.
function normalizeMessage(text) {
  return String(text || '').replace(/[‐‑]/g, '-').replace(/：/g, ':')
    .replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ');
}

export function extractCode(text) {
  let best = null, bestScore = 0, ambiguous = false;
  for (const token of tokens(normalizeMessage(text))) {
    const score = evidence(token);
    if (score > bestScore) {
      best = { code: token.code, confidence: score === EXPLICIT ? 'rule' : 'weak' };
      bestScore = score;
      ambiguous = false;
    } else if (score && score === bestScore && token.code !== best.code) {
      ambiguous = true;
    }
  }
  return ambiguous ? null : best;
}

// A model suggestion must be the sole plausible value in the supplied text.
// This also prevents an ambiguous rule result from being revived by a guess.
export function groundedModelCode(text, proposed) {
  const message = normalizeMessage(text);
  if (!AUTH_INTENT.test(message) || !/^[A-Za-z0-9]{4,8}$/.test(proposed) || !/\d/.test(proposed)) return null;
  const values = new Set();
  for (const token of tokens(message)) {
    if (/^(?:19|20)\d\d$/.test(token.code)) continue;
    values.add(token.code);
  }
  return values.size === 1 && values.has(proposed) ? proposed : null;
}

const ALIASES = {
  microsoftonline: ['microsoft'],
  live: ['microsoft'],
  office: ['microsoft'],
  google: ['google'],
  youtube: ['google', 'youtube'],
  amazon: ['amazon'],
  apple: ['apple'],
  icloud: ['apple'],
  fb: ['facebook', 'meta'],
  facebook: ['facebook', 'meta'],
  instagram: ['instagram', 'meta'],
  x: ['twitter', 'x'],
  twitter: ['twitter', 'x'],
  claude: ['claude', 'anthropic'],
  npmjs: ['npm'],
};

// hostname -> lowercase brand words that a legit message from that site would probably contain
export function brandTokens(host) {
  if (!host) return [];
  const labels = host.toLowerCase().replace(/^www\./, '').split('.');
  const twoPart = ['co', 'com', 'org', 'net', 'gov', 'ac'];
  let idx = labels.length - 2;
  if (labels.length >= 3 && twoPart.includes(labels[labels.length - 2])) idx = labels.length - 3;
  const base = labels[Math.max(0, idx)];
  const out = new Set([base, ...(Object.hasOwn(ALIASES, base) ? ALIASES[base] : [])]);
  return [...out].filter((s) => s.length >= 2);
}

const GENERIC_BRANDS = new Set(['your', 'verification', 'verify', 'code', 'login', 'security', 'account', 'auth', 'app', 'online', 'otp', 'pin']);

export function matchesBrand(text, host) {
  // For manual ranking only. Match whole alphabetic words so a host
  // cannot probe for the digits of a code.
  const lower = String(text).toLowerCase().replace(/[ \t]+/g, ' ');
  return brandTokens(host).some(word => {
    if (!/^[a-z]{2,63}$/.test(word) || GENERIC_BRANDS.has(word)) return false;
    // Allow multiword brands (Northwest Registered Agent) without substring probes.
    const name = word.length >= 5 ? [...word].join(' ?') : word;
    return new RegExp(`\\b${name}\\b`).test(lower);
  });
}

export function validDomain(value) {
  const domain = String(value || '').trim().toLowerCase();
  return !!domain && domain.length <= 253 && domain.includes('.') &&
    domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    ? domain : '';
}

function senderDomain(message) {
  const sender = message.source === 'mail' ? message.senderAddress
    : ['gmail', 'outlook'].includes(message.source) ? message.from : null;
  const address = String(sender || '').trim().toLowerCase();
  const mailbox = /^[^<>]*<([^<>]+)>$/.exec(address)?.[1] || address;
  const raw = /^[^\s,<>"@]+@([a-z0-9.-]+)$/.exec(mailbox)?.[1];
  return validDomain(raw);
}

function matchesSenderDomain(domain, expected) {
  return !!domain && !!expected && (domain === expected || domain.endsWith('.' + expected));
}

// A campus may host student-run pages. Sender affinity alone cannot authorize
// prompting there; automatic school prompts require an explicit @host #code
// binding unless the user explicitly trusts the host + sender domain in settings.
export function portalMatch(message, host, code, confidence) {
  const school = /(?:^|\.)([a-z0-9-]+\.edu)$/.exec(host)?.[1];
  if (!school || message.browserPreview || message.mailPreview || confidence === 'model') return false;
  const boundHost = boundOrigin(message.text, host, code);
  if (!boundHost) return false;
  if (!matchesSenderDomain(senderDomain(message), school)) return false;
  // Nine digits can only be extracted with an explicit temporary/one-time PIN label.
  if (confidence === 'rule' || code.length === 9) return true;
  const named = /\bverification code for ([\p{L}'’ -]+) is\s*[:=-]?\s*([a-z0-9]+)\b/iu.exec(normalizeMessage(message.text));
  return named?.[2] === code && named[1].toLowerCase().split(' ').includes(school.split('.')[0]);
}

// User-configured trusted prompt site: an exact HTTPS host paired with an exact
// sender domain in extension settings. Still requires non-preview full content,
// explicit code evidence, no conflicting @otherhost binding, and OS approval.
export function trustedSiteMatch(message, host, code, confidence, trustedSender) {
  const expected = validDomain(trustedSender);
  if (!expected || message.browserPreview || message.mailPreview || confidence === 'model') return false;
  const boundHost = boundOrigin(message.text, host, code);
  if (boundHost === null) return false;
  if (!matchesSenderDomain(senderDomain(message), expected)) return false;
  if (confidence === 'rule' || code.length === 9) return true;
  const named = /\bverification code for ([\p{L}'’ -]+) is\s*[:=-]?\s*([a-z0-9]+)\b/iu.exec(normalizeMessage(message.text));
  const brand = expected.split('.')[0];
  return named?.[2] === code && brand.length >= 3 && named[1].toLowerCase().split(' ').includes(brand);
}

// Text similarity ranks candidates; it is never authorization to disclose a code.
// Only reviewed, exact authentication hosts (or user-trusted host + sender pairs)
// may prompt automatically. Unknown services keep the explicit review flow.
const AUTO_FILL_HOSTS = {
  'accounts.google.com': ['google'],
  'github.com': ['github'],
  'gitlab.com': ['gitlab'],
  'bitbucket.org': ['bitbucket'],
  'appleid.apple.com': ['apple'],
  'account.apple.com': ['apple'],
  'idmsa.apple.com': ['apple'],
  'login.microsoftonline.com': ['microsoft'],
  'login.live.com': ['microsoft'],
  'www.amazon.com': ['amazon'],
  'amazon.com': ['amazon'],
  'www.facebook.com': ['facebook', 'meta'],
  'www.instagram.com': ['instagram'],
  'x.com': ['twitter'],
  'twitter.com': ['twitter'],
  'dash.cloudflare.com': ['cloudflare'],
  'dashboard.stripe.com': ['stripe'],
  'discord.com': ['discord'],
  'slack.com': ['slack'],
  'id.atlassian.com': ['atlassian'],
  'www.dropbox.com': ['dropbox'],
  'www.paypal.com': ['paypal'],
  'www.linkedin.com': ['linkedin'],
  'www.reddit.com': ['reddit'],
  'www.npmjs.com': ['npm'],
  'npmjs.com': ['npm'],
  'auth.openai.com': ['openai'],
  'claude.ai': ['claude', 'anthropic'],
  'linear.app': ['linear'],
  'www.notion.so': ['notion'],
  'vercel.com': ['vercel'],
  'accounts.shopify.com': ['shopify'],
};

const brands = [...new Set(Object.values(AUTO_FILL_HOSTS).flat())];

// All other sites require private review. Skip their background mailbox
// reads entirely. Campus messages still need portalMatch to authorize a prompt.
export function canPromptAt(host, trustedSender = '') {
  return Object.hasOwn(AUTO_FILL_HOSTS, host) || /(?:^|\.)[a-z0-9-]+\.edu$/.test(host) || !!validDomain(trustedSender);
}

const BRANDED_LABEL = new RegExp(`\\b(?:${brands.join('|')}) (?:account |launch )?code\\b\\s*(?:is\\s*)?[:=–—-]?\\s*$`, 'i');

// An origin-bound SMS ends in "@hostname #code". Reject extra destinations,
// duplicate markers, malformed bindings and a code differing even in case.
// Empty means unbound; null must be excluded from manual and prompted results.
function boundOrigin(text, host, code) {
  const marker = /(?:^|\s)@[^\s#]*\s*#/g;
  if (!marker.test(text)) return '';
  if (marker.test(text)) return null;
  const trimmed = text.trimEnd();
  const lastLine = trimmed.slice(Math.max(trimmed.lastIndexOf('\r'), trimmed.lastIndexOf('\n')) + 1);
  const binding = /^@([a-z0-9.-]+) #([a-z0-9]+)$/i.exec(lastLine);
  return binding && binding[1].toLowerCase() === host && binding[2] === code ? host : null;
}

const BRAND_PREFIX = new RegExp(`(?:^|\\s|\\[)(${brands.join('|')})(?: id| account| launch)?[:\\]]? +(?:your )?$`, 'i');
function brandedCode(text, host, code) {
  if (!Object.hasOwn(AUTO_FILL_HOSTS, host)) return false;
  let matched = false;
  for (const token of tokens(normalizeMessage(text))) {
    if (!evidence(token)) continue;
    if (token.code !== code) return false;
    const reverse = REVERSE_LABEL.exec(token.after);
    if (reverse && (LABEL_END.test(token.before) || BRANDED_LABEL.test(token.before))) return false;
    const phrase = reverse?.[0] || token.before;
    const label = LABEL_END.exec(phrase) || /\bcode\s*(?:is\s*)?[:=–—-]?\s*$/i.exec(phrase);
    const brand = label && BRAND_PREFIX.exec(phrase.slice(0, label.index));
    if (!brand || !AUTO_FILL_HOSTS[host].includes(brand[1].toLowerCase())) return false;
    matched = true;
  }
  return matched;
}

export function matchDestination(message, host, code, confidence, { passive = false, trustedSender = '' } = {}) {
  host = String(host || '').toLowerCase();
  const boundHost = boundOrigin(message.text, host, code);
  if (boundHost === null) return null;
  const preview = message.browserPreview || message.mailPreview;
  const branded = !preview && confidence === 'rule' && brandedCode(message.text, host, code);
  const promptFill = branded || portalMatch(message, host, code, confidence)
    || trustedSiteMatch(message, host, code, confidence, trustedSender);
  // A passive lookup must never wake or return a candidate based on private
  // words in its sender, subject or body.
  if (passive && !promptFill) return null;
  return {
    ...(boundHost && !preview ? { boundHost } : {}),
    ...(passive ? { passiveMatch: true } : {}),
    brandMatch: promptFill || !!boundHost || matchesBrand(message.text, host)
      || matchesBrand(message.senderAddress || message.from || '', host),
    promptFill,
    autoFill: message.source === 'messages' && !!boundHost && branded,
  };
}

export function mayAutoFill(text, host) {
  const result = extractCode(text);
  return !!result && matchDestination({ text, source: 'messages' }, host, result.code, result.confidence)?.autoFill === true;
}

export function compareCandidates(a, b) {
  return Number(b.promptFill) - Number(a.promptFill) ||
    Number(b.brandMatch) - Number(a.brandMatch) || b.receivedAt - a.receivedAt;
}
