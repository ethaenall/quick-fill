// Run only inside Quick Fill's own setup controls. This call never reads Mail.
(() => {
  const runtime = (globalThis.browser ?? globalThis.chrome)?.runtime;
  const button = document.getElementById('appleMailChoice');
  if (!runtime || !button || runtime.getManifest?.()?.background?.service_worker === 'windows.mjs') return;
  const status = document.getElementById('appleMailState');
  const finish = document.getElementById('finishSetup');
  if (finish) finish.addEventListener('click', async event => {
    if (!event.isTrusted) return;
    const tabs = (globalThis.browser ?? globalThis.chrome).tabs;
    const tab = await tabs.getCurrent();
    if (tab?.id != null) await tabs.remove(tab.id);
  });
  let enabled = false;
  let revision = 0;
  let saving = false;

  function render(result) {
    const online = result?.ok === true;
    enabled = online && result.enabled === true;
    if (finish) {
      finish.hidden = !enabled;
      document.getElementById('setupTitle').textContent = enabled ? 'Apple Mail is selected' : 'Use codes from Apple Mail';
      document.getElementById('mailIntro').hidden = enabled;
      button.classList.toggle('secondary', enabled);
    }
    button.hidden = false;
    button.disabled = !online;
    button.textContent = enabled ? 'Stop using Apple Mail' : 'Use Apple Mail';
    status.textContent = !online ? 'Open Quick Fill.app and finish setup, then return here.'
      : enabled ? (finish ? 'You can return to your sign-in. Quick Fill will offer a code when it finds a match.' : 'Apple Mail is selected. Quick Fill will ask before filling a code.')
      : 'Use verification emails already delivered to Mail on this Mac.';
    document.documentElement.classList.toggle('standalone-mail',result?.embedded === true);
    document.documentElement.classList.toggle('apple-mail-only', result?.embedded === true || enabled);
    document.documentElement.classList.toggle('mailbox-available', online || result?.embedded === true);
  }
  async function refresh() {
    if (saving) return;
    const id = ++revision;
    const result = await runtime.sendMessage({type:'appleMailSetup'}).catch(() => null);
    if (id === revision) render(result);
  }
  button.addEventListener('click', async event => {
    if (!event.isTrusted || saving) return;
    ++revision;
    saving = true;
    button.disabled = true;
    const result = await runtime.sendMessage({type:'selectAppleMail', enabled:!enabled}).catch(() => null);
    saving = false;
    if (result?.ok) render(result);
    else {
      status.textContent = 'The change could not be saved. Reopen Quick Fill.app and try again.';
      button.disabled = false;
    }
  });
  window.addEventListener('focus', refresh);
  refresh();
})();
