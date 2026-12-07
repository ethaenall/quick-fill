// Bundled after the production matcher and form writer. No extension APIs.
const examples = [
  ['Your verification code is 047281.', '047281'],
  ['Your verification code is k4M2xB.', 'k4M2xB'],
  ['Your temporary PIN is 054917328.', '054917328'],
  ['Your applicant ID is 054917328.', null],
];
const $ = id => document.getElementById(id);
const choices = [...document.querySelectorAll('nav button')];
const form = document.querySelector('form');
let current, timer;

function stage(step, label, message) {
  $('stage').dataset.step = step;
  $('verdict').textContent = label;
  $('verdict').hidden = !label;
  $('message').textContent = message;
  $('go').hidden = step !== 'ready';
  $('secondary').hidden = step === 'wait' || step === 'unlock';
  $('secondary').textContent = step === 'ready' ? 'Cancel' : 'Replay';
}

function run(index) {
  clearTimeout(timer);
  current = index;
  choices.forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === index)));
  const [sample, expected] = examples[index];
  const text = expected ? sample + '\n@apply.example.edu #' + expected : sample;
  $('email').textContent = text;
  $('boxes').replaceChildren();
  for (let i = 0; i < (index < 2 ? 6 : 1); i++) {
    const input = document.createElement('input');
    input.name = 'code';
    input.maxLength = index < 2 ? 1 : 9;
    input.style.setProperty('--i', i);
    $('boxes').append(input);
  }
  stage('wait', 'New email', 'Checking the sample message…');
  timer = setTimeout(() => {
    const result = extractCode(text);
    const mail = { source: 'mail', senderAddress: 'admissions@example.edu', text };
    if (!result || !matchDestination(mail, 'apply.example.edu', result.code, result.confidence)?.promptFill) {
      stage('locked', 'No code', index === 3 ? 'An applicant ID stays out of the code field.' : 'Quick Fill could not match this message.');
      return;
    }
    stage('ready', '', 'The message names apply.example.edu. Approve or cancel.');
    $('go').onclick = () => {
      stage('unlock', 'Approved', '');
      timer = setTimeout(() => {
        const inputs = [...form.elements];
        const target = inputs.length === 1 ? inputs[0] : AF.findSplitGroups(inputs)[0];
        const filled = target && AF.fillOtp(target, result.code);
        const value = new FormData(form).getAll('code').join('');
        if (filled && value === expected) stage('done', 'Code filled', 'The form received ' + value + '. Nothing was submitted.');
        else stage('locked', 'Check failed', 'The form did not receive the expected code.');
        $('secondary').focus({ preventScroll:true });
      }, 460);
    };
  }, 1100);
}

choices.forEach((btn, i) => btn.onclick = () => run(i));
$('secondary').onclick = () => {
  if ($('stage').dataset.step !== 'ready') return run(current);
  stage('locked', 'Canceled', 'The field stayed empty. No code was shared.');
};

function evaluateCustom() {
  const host = $('customHost').value.trim().toLowerCase();
  const sender = $('customSender').value.trim();
  const trustedSender = $('customTrusted').value.trim().toLowerCase();
  const text = $('customText').value;
  const out = $('customResult');
  const parsed = extractCode(text);
  if (!parsed) {
    out.dataset.verdict = 'none';
    out.textContent = 'Ignored — no unambiguous verification code was detected.';
    return;
  }
  const mail = { source: 'mail', senderAddress: sender, text };
  const route = matchDestination(mail, host, parsed.code, parsed.confidence, { trustedSender });
  if (!route) {
    out.dataset.verdict = 'none';
    out.textContent = `Blocked (${parsed.code}) — message has a conflicting or malformed @host binding.`;
    return;
  }
  if (route.promptFill) {
    out.dataset.verdict = 'prompt';
    out.textContent = `Prompt for approval — code ${parsed.code} (${parsed.confidence} match) qualifies for Touch ID / Windows Hello on ${host}.`;
    return;
  }
  if (route.brandMatch) {
    out.dataset.verdict = 'review';
    out.textContent = `Private review only — code ${parsed.code} (${parsed.confidence} match) stays locked until you click Review code.`;
    return;
  }
  out.dataset.verdict = 'none';
  out.textContent = `Withheld (${parsed.code}, ${parsed.confidence} match) — does not match ${host || 'a hostname'}.`;
}
for (const id of ['customHost', 'customSender', 'customTrusted', 'customText']) {
  $(id).addEventListener('input', evaluateCustom);
}
evaluateCustom();
run(0);
