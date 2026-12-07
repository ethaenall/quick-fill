const state = document.getElementById('state');
function show(enabled) {
  state.textContent = enabled ? 'Quick Fill is on. Open its Safari toolbar button and choose Use Apple Mail to get verification codes.'
    : 'Turn on Quick Fill in Safari Settings. Then open its toolbar button to choose Apple Mail or fill a form.';
}
function safariSettingsFailed() {
  document.getElementById('error').textContent = 'Open Safari → Settings → Extensions and enable Quick Fill.';
}
document.getElementById('setup').addEventListener('click', () => window.webkit.messageHandlers.controller.postMessage('setup'));
