const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const pc = api.runtime.getManifest?.()?.background?.service_worker === 'windows.mjs';

if (pc) for (const id of ['checkGmail', 'diagnostics', 'hint']) $(id).hidden = true;

function formatDuration(seconds) {
  if (seconds > 0 && seconds < 1) return '<1s';
  const rounded = Math.round(seconds);
  if (rounded < 60) return rounded + 's';
  if (rounded < 3600) return Math.floor(rounded / 60) + 'm' + (rounded % 60 ? ' ' + rounded % 60 + 's' : '');
  const minutes = Math.round(seconds / 60);
  return Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '');
}

function renderSavings(stats, now = Date.now()) {
  const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
  const codes = count(stats?.codes), fields = count(stats?.fields), passwords = count(stats?.passwords);
  const total = codes * 20 + fields * 4 + passwords * 15;
  const label = (n, unit) => n + ' ' + unit + (n === 1 ? '' : 's');
  $('saved').textContent = formatDuration(total);
  $('savedDetail').textContent = [label(codes, 'code'), label(fields, 'field'), label(passwords, 'password')].join(' · ');
  $('rates').hidden = true;
  if (!total) { $('basis').textContent = 'No fills yet'; return; }
  if (!Number.isFinite(stats.since) || stats.since <= 0 || stats.since > now) {
    $('basis').textContent = 'Start date unavailable';
    return;
  }
  const days = (now - stats.since) / 86_400_000;
  if (days < 1) { $('basis').textContent = 'Averages start after 24 hours'; return; }
  // Use the full elapsed time, including days without a fill. Round only for display.
  const daily = total / days;
  $('perDay').textContent = formatDuration(daily);
  $('perMonth').textContent = formatDuration(daily * 365 / 12);
  $('perYear').textContent = formatDuration(daily * 365);
  $('basis').textContent = 'Based on ' + label(Math.round(days), 'day');
  $('rates').hidden = false;
}

// The local counters are available even when the helper is offline.
api.storage.local.get('stats').then(({ stats }) => renderSavings(stats)).catch(() => {
  $('saved').textContent = '—';
  $('basis').textContent = 'Fill counts unavailable';
});

(async () => {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { host = new URL(tab.url).hostname; } catch {}
  $('host').textContent = host || 'this site';

  const h = await api.runtime.sendMessage({ type: 'health' });
  const s = await api.runtime.sendMessage({ type: 'getSettings' });
  $('dot').className = 'dot ' + (h.ok ? 'ok' : 'bad');
  $('status').textContent = h.ok ? 'Helper connected' : { 'no-token': 'Open Quick Fill settings to choose a code source', 'bad-token': 'Reconnect in Quick Fill settings', 'helper-offline': 'Helper is not running' }[h.reason] || 'Helper problem';
  if (h.ok) {
    const model = h.data.localModel?.status;
    $('hint').textContent = model === 'configured' ? `Local model configured · ${h.data.llm}`
      : model === 'needs_authenticated_setup' ? 'Local model paused · set up a verified HTTPS connection'
      : !model && h.data.llm ? 'Local model needs an updated helper' : 'Local model off';
  }
  const gmailLabel = (g = {}) => {
    if (!h.ok) return '';
    if (g.mode !== 'browser') {
      const connection = g.api || {};
      if (g.reason) return gmailError(g.reason);
      if (connection.connected) return `${connection.account || g.account} · ${g.autoCheck === false ? 'automatic checks off' : 'connected, no Gmail tab needed'}${connection.error ? ` · ${gmailError(connection.error)}` : ''}`;
      if (connection.error) return gmailError(connection.error);
      if (['connecting', 'pending', 'authorizing', 'authorization-pending'].includes(connection.state)) return 'Finish authorizing Gmail in the Google tab';
      return `${g.account || 'Gmail'} · ${connection.configured ? 'authorization needed' : 'setup needed in settings'}`;
    }
    return 'Gmail tab reading has been retired. Select direct Gmail or Apple Mail in setup.';
  };
  let currentGmail = h.data?.gmail || {};
  const canCheckGmail = (g) => h.ok && g.mode === 'direct' && !!g.api?.connected;
  const updateGmail = (g = {}) => {
    currentGmail = g;
    $('gmailStatus').textContent = gmailLabel(g);
    const direct = g.mode !== 'browser';
    $('checkGmail').disabled = !canCheckGmail(g);
    $('connectGmail').hidden = !h.ok || !direct || !!g.api?.connected;
    $('connectGmail').textContent = g.api?.configured ? 'Connect Gmail' : 'Set up Gmail';
  };
  if (pc) {
    const m = h.data?.mailbox;
    $('status').textContent = !h.ok ? 'Check the companion in Settings' : m?.connected ? 'Inbox connected' : 'Connect an inbox in Settings';
    $('gmailStatus').textContent = m?.lastFailure ? 'Last check failed. Open Settings for details.' : m?.account || 'Each code requires Windows Hello.';
  } else updateGmail(h.data?.gmail);
  $('checkGmail').onclick = async () => {
    $('checkGmail').disabled = true;
    $('gmailStatus').textContent = 'Checking Gmail for recent codes…';
    try { updateGmail(await api.runtime.sendMessage({ type: 'checkGmail' })); }
    catch { $('gmailStatus').textContent = 'Could not check Gmail'; }
    finally { $('checkGmail').disabled = !canCheckGmail(currentGmail); }
  };
  $('connectGmail').onclick = async () => {
    if (!h.data?.gmail?.api?.configured) { api.runtime.openOptionsPage(); window.close(); return; }
    $('connectGmail').disabled = true;
    try {
      const result = await api.runtime.sendMessage({ type: 'gmailConnect' });
      $('gmailStatus').textContent = result?.ok ? 'Finish authorizing Gmail in the Google tab' : gmailError(result?.reason || result?.error);
    } catch { $('gmailStatus').textContent = 'Could not start Gmail connection'; }
    finally { $('connectGmail').disabled = false; }
  };

  let lookup = 0;
  function clearManualCode() {
    lookup++;
    $('manualFind').disabled = false;
    $('manualStatus').textContent = 'Find a recent code, then unlock it in Quick Fill to copy.';
  }
  function siteChanged() {
    clearManualCode();
    $('manualStatus').textContent = 'The page changed. Reopen Quick Fill on the sign-in page.';
    $('manualFind').disabled = true;
  }
  api.tabs.onUpdated?.addListener((id, change) => {
    if (id === tab.id && (change.status === 'loading' || (change.url && change.url !== tab.url))) siteChanged();
  });
  api.tabs.onActivated?.addListener(active => {
    if (active.windowId === tab.windowId && active.tabId !== tab.id) siteChanged();
  });
  $('manualCode').ontoggle = () => { if (!$('manualCode').open) clearManualCode(); };
  $('manualFind').onclick = async event => {
    if (!event.isTrusted) return;
    clearManualCode();
    const attempt = lookup;
    $('manualFind').disabled = true;
    $('manualStatus').textContent = 'Checking for a matching code…';
    try {
      const r = await api.runtime.sendMessage({ type: 'findCodeForPopup', tabId: tab.id, url: tab.url });
      if (attempt !== lookup) return;
      if (!r?.ok) {
        $('manualStatus').textContent = { disabled: 'Quick Fill is disabled on this site.', 'stale-target': 'The page changed. Reopen Quick Fill on the sign-in page.',
          'invalid-site': 'Codes require a standard HTTPS sign-in page.', 'no-token': pc ? 'Connect an inbox in Settings.' : 'Choose Use Apple Mail in Quick Fill settings.', 'bad-token': 'Reconnect the helper first.' }[r?.reason] || 'Could not reach the helper. Check the connection.';
        return;
      }
      if (!r.found) {
        $('manualStatus').textContent = 'No recent code matched this site. Check the original message.';
        return;
      }
      $('manualStatus').textContent = 'Open the Quick Fill review tab to unlock your code.';
    } catch {
      if (attempt === lookup) $('manualStatus').textContent = 'Could not check for a code. Try again.';
    } finally {
      if (attempt === lookup) $('manualFind').disabled = false;
    }
  };
  $('off').checked = s.disabledHosts.includes(host);
  $('off').onchange = async () => {
    clearManualCode();
    const disabled = $('off').checked;
    const result = await api.runtime.sendMessage({ type: 'setSiteDisabled', host, disabled }).catch(() => null);
    if (!result?.ok) $('off').checked = !disabled;
  };
  async function sendToPage(type) {
    try {
      if (type === 'getCodeNow' && tab.url) {
        const site = new URL(tab.url);
        if (site.protocol !== 'https:' || site.port || site.username || site.password) {
          $('status').textContent = 'Codes require a standard HTTPS sign-in page.';
          return;
        }
      }
      const result = await api.tabs.sendMessage(tab.id, { type });
      if (type === 'getCodeNow' && (!result || result.reason === 'no-code-box')) {
        $('manualCode').open = true;
        $('manualStatus').textContent = 'Quick Fill couldn’t identify the code field. Find a matching code here, then paste it into the form.';
        $('manualFind').focus();
        return;
      }
      if (result?.ok === false) {
        $('status').textContent = { 'no-fields': 'No fillable fields found', 'no-code-box': 'No code box found on this page', 'code-not-empty': 'Clear the code box first' }[result.reason] || 'Could not fill this page';
        return;
      }
      window.close();
    } catch {
      $('status').textContent = 'Reload this page or check Quick Fill’s site access.';
      if (type === 'getCodeNow') $('manualCode').open = true;
    }
  }
  $('fill').onclick = () => sendToPage('fillNow');
  $('code').onclick = () => sendToPage('getCodeNow');
  $('settings').onclick = () => { api.runtime.openOptionsPage(); window.close(); };
  if ($('diagnostics')) $('diagnostics').onclick = async () => {
    await api.tabs.create({ url: api.runtime.getURL('diagnostics.html') }); window.close();
  };
})();

function gmailError(reason) {
  return {
    'no-token': 'Choose Connect helper in settings',
    'bad-token': 'Reconnect this Mac in settings',
    'helper-offline': 'Start the Quick Fill helper',
    'not-configured': 'Set up Gmail in settings',
    'client-not-configured': 'Set up Gmail in settings',
    'not-connected': 'Connect Gmail to authorize access',
    'authorization-required': 'Connect Gmail to authorize access',
    'authorization-pending': 'Finish authorizing Gmail in the Google tab',
    'account-mismatch': 'Connect the selected Gmail account',
    'authorization-denied': 'Google access was declined; connect again',
    'authorization-timeout': 'Google authorization timed out; connect again',
    'authorization-cancelled': 'Google authorization was cancelled',
    'revoked': 'Gmail access expired or was removed; reconnect in settings',
    'revocation-failed': 'Credential removed from this Mac. Remove access for this app in Google Account connections.',
    'reconnect_required': 'Gmail needs a fresh connection in settings',
    'scope-mismatch': 'Gmail read access was not granted; reconnect in settings',
    'network-error': 'Could not reach Google; try again shortly',
    'timeout': 'Google took too long; try again shortly',
    'rate-limited': 'Google is limiting requests; try again shortly',
    'rate_limited': 'Google is limiting requests; try again shortly',
    'access-denied': 'Google access was declined; connect again',
    'invalid-grant': 'Gmail connection expired; connect again',
  }[reason] || 'Gmail needs attention in settings';
}
