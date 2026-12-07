const $ = (id) => document.getElementById(id);
const rpc = (msg) => chrome.runtime.sendMessage(msg).catch(() => ({ ok: false, reason: 'helper-offline' }));
const mail = (action, fields) => rpc({ type: 'mailConnection', action, ...fields });
const errors = {
  'classic-unavailable': 'Open classic Outlook for Windows and try again. New Outlook does not support this connection.',
  'classic-account': 'Quick Fill needs a Gmail or Googlemail IMAP account with its own Inbox in classic Outlook.',
  'classic-changed': 'The selected Outlook inbox changed. Choose it again to start a new session.',
  'classic-access': 'Outlook could not provide mailbox access. Check Outlook for a permission prompt or contact your organization.',
  'helper-offline': 'Install the Quick Fill companion on this PC, then check again.',
  'provider-unavailable': 'This provider is unavailable in this build.',
  'update-extension': 'Update the Quick Fill extension and try again.',
  'account-mismatch': 'The provider could not confirm the same mailbox. End this session and reconnect.',
  'authorization-denied': 'Permission was declined. You can try again.',
  'authorization-timeout': 'Sign-in expired. Connect again to start a new sign-in.',
  'scope-mismatch': 'The provider returned different permissions than Quick Fill requested.',
  'access-denied': 'The provider denied access. Your organization may restrict mailbox connections.',
  'legacy-cleanup-failed': 'Quick Fill could not remove an older saved connection. Close Chrome and Edge and run the Quick Fill installer again.',
  'legacy-connection-busy': 'Close Chrome and Edge and run the Quick Fill installer again to remove the older saved connection.',
  'update-companion': 'Run the latest Quick Fill installer, then check again.',
  'network-error': 'Could not reach the provider. Check your connection.',
  'rate-limited': 'The provider paused requests. Try again in a minute.',
  busy: 'Finish the sign-in already in progress, then check again.',
};
function say(id, text, style = '') {
  $(id).textContent = text;
  $(id).className = style;
}

const providers = {classic: 'Gmail from Outlook', gmail: 'Gmail', outlook: 'Outlook'};
let choosing = false;
function clearChoices() {
  choosing = false;
  $('choose').hidden = true;
  $('mailbox').replaceChildren();
}
function render(r) {
  if (r.connected || r.connecting || !r.ok) clearChoices();
  $('retry').hidden = r.ok && !r.lastFailure;
  $('setup').hidden = !r.ok || r.connected || r.connecting;
  $('remove').hidden = !r.connected && !r.connecting;
  $('disconnect').disabled = false;
  for (const provider of Object.keys(providers)) {
    $(provider).hidden = choosing || !r.providers?.includes(provider);
    $(provider).disabled = !r.providers?.includes(provider) || r.connecting === true;
  }
  $('classicHelp').hidden = !r.providers?.includes('classic');
  $('directHelp').hidden = choosing || !(r.providers?.includes('gmail') || r.providers?.includes('outlook'));
  if (!r.ok || r.lastFailure)
    say(
      'state',
      errors[r.reason || r.lastFailure] || 'Could not check the inbox. Check the setup and try again.',
      'problem'
    );
  else if (r.connecting) say('state', 'Connecting your inbox…');
  else if (r.connected)
    say('state', (providers[r.provider] || 'Inbox') + ' connected · ' + r.account, 'ok');
  else if (!Array.isArray(r.providers)) say('state', errors['update-companion'], 'problem');
  else if (!r.providers.length) say('state', 'Mailbox sign-in is unavailable in this build.', 'problem');
  else if (choosing) say('state', 'Choose the Gmail inbox that receives your codes.');
  else say('state', 'Choose the mailbox that receives your sign-in codes.');
}
async function check() {
  const [m, h] = await Promise.all([mail('status'), rpc({ type: 'codePolicy' })]);
  render(m);
  $('test').disabled = !h.available;
  if (h.available) say('helloStatus', 'Ready to approve with your face, fingerprint or PIN.', 'ok');
  else {
    say(
      'helloStatus',
      m.reason === 'helper-offline'
        ? 'Install the companion to enable approval.'
        : 'Codes stay locked. Set up Windows Hello in Windows Settings → Accounts → Sign-in options.',
      'problem'
    );
    $('retry').hidden = false;
  }
}
$('retry').onclick = check;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) mail('status').then(render);
});
let attempt = 0;
async function connect(provider, mailbox) {
  const current = ++attempt;
  render({ ok: true, connecting: true });
  say('state', provider === 'classic' ? 'Looking for your inbox in classic Outlook…' : 'Finish signing in in the provider tab.');
  const result = await mail('connect', { provider, ...(mailbox ? { mailbox } : {}) });
  if (current !== attempt) return;
  if (result.ok && Array.isArray(result.choices) && result.choices.length) {
    choosing = true;
    $('mailbox').replaceChildren(...result.choices.map(address => new Option(address, address)));
    $('choose').hidden = false;
    render({ok:true, providers:['classic']});
    $('mailbox').focus();
    return;
  }
  await check();
  if (!result.ok && result.reason !== 'session-ended' && current === attempt)
    say('state', errors[result.reason] || 'Could not connect. Try signing in again.', 'problem');
}
for (const provider of Object.keys(providers)) $(provider).onclick = () => connect(provider);
$('confirmMailbox').onclick = () => connect('classic', $('mailbox').value);
$('cancelMailbox').onclick = () => { clearChoices(); check(); };
$('disconnect').onclick = async () => {
  ++attempt;
  $('disconnect').disabled = true;
  await mail('disconnect');
  await check();
};
$('test').onclick = async () => {
  $('test').disabled = true;
  say('helloStatus', 'Waiting for Windows Hello…');
  const r = await rpc({ type: 'testCodeUnlock' });
  say(
    'helloStatus',
    r.authorized
      ? 'Windows Hello verified you.'
      : r.reason === 'auth-cancelled'
        ? 'Canceled. Codes stayed locked.'
        : 'Could not verify you. Keep this window active and try again.',
    r.authorized ? 'ok' : 'problem'
  );
  $('test').disabled = false;
};
async function preferences() {
  const [s, { profile = {} }] = await Promise.all([rpc({ type: 'getSettings' }), rpc({ type: 'getProfile' })]);
  for (const id of ['autoOtp', 'passwordButton']) $(id).checked = !!s[id];
  $('profileMode').value = s.profileMode;
  $('profileOrigins').value = s.profileOrigins.join('\n');
  $('trustedPromptSites').value = (s.trustedPromptSites || []).join('\n');
  const fields = {
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Email',
    username: 'Username',
    phone: 'Phone',
    dob: 'Birthday',
    street: 'Street',
    address2: 'Address line 2',
    city: 'City',
    state: 'State or province',
    zip: 'Postal code',
    country: 'Country',
    company: 'Company',
  };
  for (const [key, label] of Object.entries(fields)) {
    const wrap = document.createElement('label'),
      input = document.createElement('input');
    wrap.textContent = label;
    input.id = 'profile-' + key;
    input.type = { dob: 'date', phone: 'tel', email: 'email' }[key] || 'text';
    input.value = profile[key] || '';
    wrap.append(input);
    $('profile').append(wrap);
  }
  $('save').onclick = async () => {
    const preferences = { autoOtp: $('autoOtp').checked, passwordButton: $('passwordButton').checked, profileMode: $('profileMode').value };
    const profile = Object.fromEntries(Object.keys(fields).map(key => [key, $('profile-' + key).value.trim()]));
    const result = await rpc({
      type: 'saveProfile',
      profile,
      preferences,
      origins: $('profileOrigins').value,
      promptSites: $('trustedPromptSites').value,
    });
    if (!result.ok) {
      return say(
        'saved',
        result.reason === 'invalid-origins'
          ? 'Use exact HTTPS addresses without paths or wildcards.'
          : result.reason === 'invalid-prompt-sites'
            ? 'Use one site.hostname @ sender.domain pair per line.'
            : 'Could not save preferences.',
        'error'
      );
    }
    say('saved', 'Preferences saved.', 'ok');
  };
}
check();
preferences().catch(() => say('saved', 'Could not load preferences.', 'error'));
