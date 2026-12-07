const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const CHECKS = ['autoOtp', 'passwordButton', 'useLocalModel', 'plusAddress', 'autoSensitive'];

let gmailConnected = false;

(async () => {
  const [s, { profile = {} }] = await Promise.all([
    api.runtime.sendMessage({ type: 'getSettings' }),
    api.runtime.sendMessage({ type: 'getProfile' }),
  ]);
  CHECKS.forEach((k) => ($(k).checked = !!s[k]));
  $('profileMode').value = s.profileMode;
  $('profileOrigins').value = s.profileOrigins.join('\n');
  $('trustedPromptSites').value = (s.trustedPromptSites || []).join('\n');
  $('connectHelper').onclick = () => $('helperFile').click();
  $('helperFile').onchange = async () => {
    const file = $('helperFile').files?.[0];
    if (!file) return;
    $('connectHelper').disabled = true;
    $('save').disabled = true;
    try {
      if (file.size > 65_536) throw Error();
      const { channelKey: token, port, channelVersion } = JSON.parse(await file.text());
      const paired = await api.runtime.sendMessage({ type: 'pairHelper', token, port, channelVersion });
      if (!paired?.ok) throw Error();
      $('pairStatus').textContent = 'Connected securely to this Mac.';
      await refreshGmail();
    } catch {
      $('pairStatus').textContent = 'Could not verify the helper. Run npm run setup and choose its config.json here.';
    } finally {
      $('helperFile').value = '';
      $('connectHelper').disabled = false;
      $('save').disabled = false;
    }
  };
  await refreshGmail();
  document.querySelectorAll('#profile [data-k]').forEach((el) => (el.value = profile[el.dataset.k] || ''));

  $('save').onclick = async () => {
    const preferences = Object.fromEntries(CHECKS.map(key => [key, $(key).checked]));
    preferences.modelConsent = preferences.useLocalModel;
    preferences.profileMode = $('profileMode').value;
    const profile = Object.fromEntries(Array.from(document.querySelectorAll('#profile [data-k]'), el => [el.dataset.k, el.value.trim()]));
    const saved = await api.runtime.sendMessage({
      type: 'saveProfile',
      profile,
      preferences,
      origins: $('profileOrigins').value,
      promptSites: $('trustedPromptSites').value,
    }).catch(() => null);
    if (!saved?.ok) {
      $('msg').textContent = saved?.reason === 'invalid-origins'
        ? 'Use exact HTTPS addresses without paths or wildcards.'
        : saved?.reason === 'invalid-prompt-sites'
          ? 'Use one site.hostname @ sender.domain pair per line.'
          : 'Could not save the profile and settings.';
      $('msg').style.color = '#ff9f0a';
      return;
    }
    const h = await api.runtime.sendMessage({ type: 'health' });
    $('msg').textContent = h.ok ? 'Saved — helper connected' : 'Profile and settings saved.';
    $('msg').style.color = h.ok ? '#30d158' : '#ff9f0a';
    await refreshGmail();
  };
  $('gmailChooseClient').onclick = () => $('gmailClientFile').click();
  $('gmailClientFile').onchange = async () => {
    const file = $('gmailClientFile').files?.[0];
    if (!file) return;
    $('gmailChooseClient').disabled = true;
    try {
      if (file.size > 65_536) throw new Error('invalid-client');
      const client = JSON.parse(await file.text());
      const result = await api.runtime.sendMessage({ type: 'gmailClient', client });
      if (!result?.ok) throw new Error(result?.reason || result?.error || 'unavailable');
      await refreshGmail();
      $('gmailStatus').textContent = result.warning ? gmailError(result.warning) : 'Setup file saved on this Mac. Connect Gmail to authorize access.';
    } catch (error) {
      $('gmailStatus').textContent = error instanceof SyntaxError ? gmailError('invalid-client') : gmailError(error.message);
    } finally {
      // The downloaded credentials are never copied to extension storage.
      $('gmailClientFile').value = '';
      $('gmailChooseClient').disabled = false;
    }
  };
  $('gmailConnect').onclick = async () => {
    $('gmailConnect').disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'gmailConnect' });
      if (!result?.ok) throw new Error(result?.reason || result?.error || 'unavailable');
      $('gmailStatus').textContent = 'Finish authorizing Gmail in the Google tab.';
      watchAuthorization();
    } catch (error) { $('gmailStatus').textContent = gmailError(error.message); }
    finally { $('gmailConnect').disabled = false; }
  };
  $('gmailCheck').onclick = async () => {
    $('gmailCheck').disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'checkGmail' });
      if (result?.ok === false || result?.reason) throw new Error(result.reason || result.error);
      await refreshGmail();
    } catch (error) { $('gmailStatus').textContent = gmailError(error.message); }
    finally { $('gmailCheck').disabled = !gmailConnected; }
  };
  $('gmailDisconnect').onclick = async () => {
    $('gmailDisconnect').disabled = true;
    clearInterval(authorizationTimer);
    try {
      const result = await api.runtime.sendMessage({ type: 'gmailDisconnect' });
      if (!result?.ok) throw new Error(result?.reason || result?.error || 'unavailable');
      await refreshGmail();
      if (result.warning) $('gmailStatus').textContent = gmailError(result.warning);
    } catch (error) { $('gmailStatus').textContent = gmailError(error.message); }
    finally { $('gmailDisconnect').disabled = false; }
  };
})().catch(() => { $('msg').textContent = 'Could not load Quick Fill settings.'; });

let changingPolicy = false;
let policyVersion = 0;
async function refreshCodePolicy() {
  if (changingPolicy) return;
  const version = ++policyVersion;
  const r = await api.runtime.sendMessage({ type: 'codePolicy' }).catch(() => null);
  if (changingPolicy || version !== policyVersion) return;
  const ready = r?.ok === true && r.riskMode === false && r.available === true;
  $('codeProtection').textContent = ready ? 'Each code requires Touch ID or your Mac login password.'
    : 'Quick Fill Mailbox or Mac authentication is unavailable. Codes are locked.';
  $('testUnlock').disabled = !ready;
  $('testUnlock').onclick = event => changeProtection(event, { type: 'testCodeUnlock' });
}
async function changeProtection(event, request) {
  if (!event.isTrusted || changingPolicy) return;
  changingPolicy = true;
  $('testUnlock').disabled = true;
  $('riskStatus').textContent = 'Confirm with Touch ID or your Mac login password.';
  const result = await api.runtime.sendMessage(request).catch(() => null);
  if (request.type === 'testCodeUnlock' && result?.ok === true && result.tested === true) {
    $('riskStatus').textContent = 'Mac authentication succeeded.';
  } else {
    $('riskStatus').textContent = result?.reason === 'auth-cancelled' ? 'Authentication canceled.' : 'Could not complete this request.';
  }
  changingPolicy = false;
  await refreshCodePolicy();
}
refreshCodePolicy();
window.addEventListener('focus', refreshCodePolicy);

function gmailError(reason) {
  return {
    'no-token': 'Choose Connect helper above.',
    'bad-token': 'Reconnect this Mac above.',
    'helper-offline': 'Start the Quick Fill helper, then try again.',
    'invalid-client-config': 'Choose the downloaded JSON for a Google Desktop app OAuth client.',
    'invalid-client': 'Choose the downloaded JSON for a Google Desktop app OAuth client.',
    'not-configured': 'Choose a Google Desktop app OAuth client JSON file first.',
    'client-not-configured': 'Choose a Google Desktop app OAuth client JSON file first.',
    'not-connected': 'Connect Gmail to authorize access.',
    'authorization-required': 'Connect Gmail to authorize access.',
    'authorization-pending': 'Finish authorizing Gmail in the Google tab.',
    'account-mismatch': 'Authorize the selected Gmail account shown above.',
    'authorization-denied': 'Google access was declined. Connect Gmail to try again.',
    'authorization-timeout': 'The Google authorization timed out. Connect Gmail to try again.',
    'authorization-cancelled': 'The Google authorization was cancelled. Connect Gmail to try again.',
    'revoked': 'Gmail access has expired or was removed. Connect Gmail again.',
    'reconnect_required': 'Gmail needs a fresh connection. Connect Gmail again.',
    'scope-mismatch': 'Google did not grant Gmail read access. Connect Gmail again and allow it.',
    'network-error': 'Could not reach Google. Check your connection and try again.',
    'timeout': 'Google took too long to respond. Try again.',
    'rate-limited': 'Google is limiting requests. Wait a moment, then try again.',
    'rate_limited': 'Google is limiting requests. Wait a moment, then try again.',
    'callback-unavailable': 'Quick Fill Mailbox could not start Google sign-in. Try connecting again.',
    'credential-store-error': 'Unlock your Mac and retry. If the error persists, run the current signed Quick Fill setup to check provisioning and complete the Gmail upgrade.',
    'invalid-credentials': 'The saved Gmail credential could not be verified. Disconnect direct Gmail to remove it.',
    'revocation-failed': 'Quick Fill removed the saved credential from this Mac. Google access may still be active. Open your Google Account connections and remove access for this app.',
    'client-save-failed': 'The helper could not save the Google setup file. Check the helper and try again.',
    'access-denied': 'Google access was declined. Connect Gmail to try again.',
    'invalid-grant': 'The Gmail connection expired. Connect Gmail again.',
    'invalid-authorization-url': 'Quick Fill Mailbox returned an invalid Google sign-in link. Try connecting again.',
  }[reason] || 'Gmail could not connect or check for codes. Check the helper setup and try again.';
}

async function refreshGmail() {
  const gmail = await api.runtime.sendMessage({ type: 'gmailConfig' });
  const direct = gmail.mode !== 'browser';
  const connection = gmail.api || {};
  gmailConnected = !gmail.reason && !!connection.connected;
  $('gmailAccount').textContent = gmail.account || 'No account selected in the helper';
  $('gmailDirect').hidden = false;
  $('gmailChooseClient').disabled = !!gmail.reason;
  $('gmailConnect').disabled = !!gmail.reason || !connection.configured;
  $('gmailConnect').textContent = connection.connected ? 'Reconnect Gmail' : 'Connect Gmail';
  $('gmailCheck').disabled = !!gmail.reason || !connection.connected;
  $('gmailDisconnect').hidden = !(connection.connected || connection.credentialPresent ||
    connection.state === 'connecting' || ['credential-store-error', 'invalid-credentials'].includes(connection.error));
  $('gmailSetupNote').hidden = !!connection.configured;
  if (gmail.reason) $('gmailStatus').textContent = gmailError(gmail.reason);
  else if (connection.error === 'revocation-failed') $('gmailStatus').textContent = gmailError(connection.error);
  else if (!direct) $('gmailStatus').textContent = 'Gmail tab reading has been retired. To use Gmail, set gmail.mode to direct and set gmail.account in your private config, then restart the settings helper.';
  else if (connection.connected) {
    const last = connection.checkedAt ? new Date(connection.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    $('gmailStatus').textContent = `${connection.account || gmail.account} connected${last ? ` · last checked ${last}` : ''}. ${connection.error ? gmailError(connection.error) : gmail.autoCheck === false ? 'Automatic checks are off in the helper.' : 'Checks automatically when a code box appears.'}`;
  } else if (connection.error) $('gmailStatus').textContent = gmailError(connection.error);
  else if (['connecting', 'pending', 'authorizing', 'authorization-pending'].includes(connection.state)) $('gmailStatus').textContent = 'Finish authorizing Gmail in the Google tab.';
  else $('gmailStatus').textContent = connection.configured ? 'Ready to connect. Gmail access has not been authorized yet.' : 'Choose your Google setup file to enable Connect Gmail.';
  return gmail;
}

let authorizationTimer;
function watchAuthorization() {
  clearInterval(authorizationTimer);
  let remaining = 150;
  authorizationTimer = setInterval(async () => {
    try {
      const gmail = await refreshGmail();
      if (gmail.api?.connected || --remaining <= 0) clearInterval(authorizationTimer);
    } catch { if (--remaining <= 0) clearInterval(authorizationTimer); }
  }, 2000);
}
window.addEventListener('unload', () => clearInterval(authorizationTimer));
