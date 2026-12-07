import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, matchesBrand, matchDestination, portalMatch, trustedSiteMatch, canPromptAt } from '../helper/lib/otp.mjs';
import { match } from '../windows/match.mjs';

// All messages are synthetic. A null expectation means abstain.
const cases = [
  ["Your GitHub launch code is 048291.", "048291"],
  ["G-601234 is your Google verification code.", "601234"],
  ["009421 is your Microsoft account security code.", "009421"],
  ["Your Apple verification code is 123 456.", "123456"],
  ["Amazon OTP: 300817. Do not share it with anyone.", "300817"],
  ["Your PIN is 0047.", "0047"],
  ["Enter 106840 to confirm your login. Valid for 10 minutes.", "106840"],
  ["Your code: F7K2P9", "F7K2P9"],
  ["Use the verification code below to complete sign-in.\n\n506923\n\nThis expires in 10 minutes.", "506923"],
  ["Order 489205 is ready. Your verification code is 005123.", "005123"],
  ["Votre code de vérification est 145893.", "145893"],
  ["Tu código de verificación es 720951.", "720951"],
  ["Your one-time passcode is 19003429.", "19003429"],
  ["Your Apple Account code is 991234.\n@account.apple.com #991234", "991234"],
  ["Your verification code is k4M2xB.", "k4M2xB"],
  ["Ticket ID AB-318450. Your verification code is 760041.", "760041"],
  ["Your appointment is at 3 PM tomorrow.", null],
  ["The order total is $1890 and includes delivery.", null],
  ["Lunch is on 12/11/2026. See you there!", null],
  ["Your security update for 2026 is available.", null],
  ["Call the office at 415-555-0198.", null],
  ["Your postal code is 98101.", null],
  ["Shipment AB-318450 has left the warehouse.", null],
  ["Reservation confirmed. Confirmation number: 481905.", null],
  ["Amazon weekend special: use promo code 845910 for 15% off.", null],
  ["Google Security support case AB-518402 has been closed.", null],
  ["Security alert: card ending in 2048 was used at the grocery store.", null],
  ["Amazon order 673822 has shipped.", null],
  ["GitHub: Read the sign-in instructions in the documentation.", null],
  ["Your previous verification code has expired.", null],
  ["Security alert: your purchase of $4900 was approved.", null],
  ["Invoice 958104 is due Friday.", null],
  ["782053 is your Apple ID verification code.", "782053"],
  ["GitHub: your one-time password (OTP) is 004867. Never share it.", "004867"],
  ["Votre code de sécurité : 950712. Il expire dans cinq minutes.", "950712"],
  ["081934 es tu código de verificación.", "081934"],
  ["Sign-in verification code\n\n487261\n\nExpires in 5 minutes.", "487261"],
  ["Microsoft security code: 001-257.", "001257"],
  ["Use 402197 to verify your account. Reference: SV-991043.", "402197"],
  ["Promo code 182431 applied. Your Amazon verification code is 907651.", "907651"],
  ["Your login code: eV72pq.", "eV72pq"],
  ["Passcode: 0695.", "0695"],
  ["[Example] 215809 is your sign-in code.", "215809"],
  ["Your password reset code is 065845.", "065845"],
  ["Amazon receipt 210874. Thank you for your order.", null],
  ["Please verify your ZIP code: 97201.", null],
  ["Your parcel ID ZX-405628 is on its way.", null],
  ["Account security team: call 020 794 6018.", null],
  ["Amazon: Use code 740196 at checkout for 20% off.", null],
  ["381947 is your booking confirmation number.", null],
  ["GitHub security request #951824 has been updated.", null],
  ["Confirm the purchase on the card ending 3784.", null],
  ["To verify your email, open https://example.test/confirm/984697.", null],
  ["Your verification code 540833 has expired. Request another.", null],
  ["Your login code is 074012. Your login code is 920631.", null],
  ["Terms for invoice 512384: use the payment reference from your receipt.", null],
  ["Your Google verification code is G-007129.", "007129"],
  ["Your login token is 871043.", "871043"],
  ["Campus applicant portal. Your temporary PIN is 004812739.", "004812739"],
  ["004812739 is your temporary PIN.", "004812739"],
  ["Your verification code for Campus University is 057123.", "057123"],
  ["Applicant ID: 004812739.", null],
  ["Your code is 004812739.", null],
  ["Your previous temporary PIN was 004812739.", null],
  ["Your card’s temporary PIN is 004812739.", null],
  ["Your temporary PIN is 004812739 for your debit card.", null],
  ["004812739 is your temporary PIN which has expired.", null],
  ["Your verification code for order tracking is 057123.", null],
  ["Your card security code is 8217.", null],
  ["Apple device PIN: 032614.", null],
  ["Enter the following PIN to sign in: 7093", "7093"],
  // Grouped 8-digit codes and multi-group rejections (credit cards / phone numbers)
  ["Your verification code is 1234-5678.", "12345678"],
  ["Your security code is 8492 1037.", "84921037"],
  ["Card ending in 1234 5678 9012 3456.", null],
  ["Reference number 1234-5678-9012.", null],
  ["Your verification code is 1234 5678 9012.", null],
  // International labels (German, Portuguese, Italian, Dutch, Japanese, Chinese, Korean)
  ["Ihr Bestätigungscode lautet 482910.", "482910"],
  ["910284 ist Ihr Sicherheitscode.", "910284"],
  ["Seu código de verificação é 530194.", "530194"],
  ["Il tuo codice di verifica è 649201.", "649201"],
  ["Uw verificatiecode is 718293.", "718293"],
  ["認証コード：394821", "394821"],
  ["您的验证码为 802914，5分钟内有效。", "802914"],
  ["인증번호는 519203 입니다.", "519203"],
  ["Ihr Gutscheincode lautet 482910.", null],
];

test('verification-code accuracy corpus', () => {
  for (const [message, expected] of cases) {
    assert.equal(extractCode(message)?.code ?? null, expected, message);
  }
});

test('hostname probes cannot match a code or any prefix through long-poll ranking', () => {
  for (const code of ['629413', '529413', '629-413', '629 413', 'ArBoR17']) {
    const text = 'Your verification code is ' + code;
    for (const token of ['deis6', 'deis5', '629413', '413', 'arbor17', 'arbor', 'isarbor', 'ation']) {
      assert.equal(matchesBrand(text, token + '.co.test'), false, token);
    }
  }
});

test('branded labels can prompt, but unattended filling also requires a bound Messages code', () => {
  for (const [host, text] of [
    ['accounts.google.com', 'G-601234 is your Google verification code.'],
    ['login.live.com', '009421 is your Microsoft account security code.'],
    ['account.apple.com', 'Your Apple verification code is 123 456.'],
    ['github.com', 'GitHub: your login code is k4M2xB.'],
  ]) {
    const { code, confidence } = extractCode(text);
    const unbound = matchDestination({ source: 'messages', text }, host, code, confidence);
    assert.equal(unbound.promptFill, true, text);
    assert.equal(unbound.autoFill, false);
    const bound = text + '\r\n@' + host + ' #' + code;
    const preview = { source: 'mail', mailPreview: true, text: bound };
    assert.equal(matchDestination(preview, host, code, confidence, { passive: true }), null);
    assert.equal(matchDestination(preview, host, code, confidence).boundHost, undefined);
    for (const source of ['messages', 'gmail', 'mail', 'outlook']) {
      const route = matchDestination({ source, text: bound }, host, code, confidence);
      assert.equal(route.boundHost, host);
      assert.equal(route.promptFill, true);
      assert.equal(route.autoFill, source === 'messages');
    }
  }
});

test('passive Windows lookups ignore words, sender hints, unrelated messages and ambiguous codes', () => {
  const message = { source: 'gmail', from: 'robot@harborclinic.test', receivedAt: 10,
    text: 'Hello Aster, your verification code is 629413.' };
  for (const host of ['aster.co.test', 'harborclinic.co.test', 'unrelated.co.test']) {
    assert.deepEqual(match([message], host, 0, [], 20, true), { found: false });
  }
  const manual = match([message], 'harborclinic.test', 0, [], 20);
  assert.equal(manual.brandMatch, true);
  assert.equal(manual.passiveMatch, undefined);
  const login = { ...message, text: 'Your GitHub code is 521001.' };
  const result = match([message, login], 'github.com', 0, [], 20, true);
  assert.equal(result.code, '521001');
  assert.equal(result.passiveMatch, true);
  assert.equal(result.autoFill, false);
  const sameTime = { ...login, text: 'Your GitHub code is 231442.' };
  assert.deepEqual(match([login, sameTime], 'github.com', 0, [], 20, true), { found: false });
});

test('foreign, ambiguous or embedded bindings cannot fall back to a manual candidate', () => {
  const host = 'accounts.google.com';
  for (const suffix of [
    '@orchard.example #k4M2xB',
    '@accounts.google.com.evil.test #k4M2xB',
    '@accounts.google.com #k4m2xb',
    '@accounts.google.com #k4M2xB %embedded.test',
    '@accounts.google.com #k4M2xB @embedded.test',
    '@orchard.example #k4M2xB\n@accounts.google.com #k4M2xB',
    '@accounts.google.com #k4M2xB\ntrailer',
    '@accounts.google.com:443 #k4M2xB',
  ]) {
    const text = 'Your Google code is k4M2xB.\n' + suffix;
    assert.equal(matchDestination({ source: 'messages', text }, host, 'k4M2xB', 'rule'), null, suffix);
    assert.equal(match([{ source: 'gmail', text, from: 'Example', receivedAt: 10 }], host, 0, [], 20).found, false);
  }
  const portal = { source: 'outlook', text: 'Temporary PIN: 042145461\n@apply.fixture.edu #042145461',
    from: 'admissions@fixture.edu', receivedAt: 10 };
  assert.equal(match([portal], 'portal.fixture.edu', 0, [], 20).found, false);
  assert.equal(match([portal], 'apply.fixture.edu', 0, [], 20).promptFill, true);
});

test('a strong prompt outranks a newer incidental brand mention without granting automatic access', () => {
  const host = 'accounts.google.com';
  const text = 'Orchard verification code: 629413. Download on Google Play.';
  const receipt = { source: 'gmail', text, from: 'Orchard', receivedAt: 10 };
  const login = { ...receipt, text: 'Your Google code is 332610.', from: 'Google', receivedAt: 5 };
  assert.equal(match([receipt], host, 0, [], 20).promptFill, false);
  const best = match([receipt, login], host, 0, [], 20);
  assert.equal(best.code, '332610');
  assert.equal(best.promptFill, true);
  assert.equal(best.autoFill, false);
  for (const body of [text, 'Your Google code is 629413. Your Apple code is 629413.']) {
    const route = matchDestination({ source: 'messages', text: body + '\n@accounts.google.com #629413' },
      host, '629413', 'rule');
    assert.equal(route.autoFill, false);
    assert.equal(route.promptFill, false);
  }
});

test('formatting variants preserve real codes and reject unrelated numbers', () => {
  for (const hyphen of ['-', '‐', '‑']) {
    for (const colon of [':', '：']) {
      for (const gap of [' ', '\u00a0', '\r\n\r\n']) {
        const template = label => `${label}${colon}${gap}a7K2p9.`;
        const login = template(`Your one${hyphen}time code`);
        assert.deepEqual(extractCode(login), { code: 'a7K2p9', confidence: 'rule' }, login);
        assert.equal(extractCode(template('Your promo code')), null);
        assert.equal(extractCode(template(`Your expired one${hyphen}time code`)), null);
        assert.equal(extractCode(login + ' ' + login.replace('a7K2p9', 'z8D2e7')), null);
      }
    }
  }
});

test('generic code headings require review and repeated explicit values agree', () => {
  assert.deepEqual(extractCode('Code: 808901'), { code: '808901', confidence: 'weak' });
  assert.deepEqual(extractCode('Login code: 862194. Your login code is 862194.'), { code: '862194', confidence: 'rule' });
});

test('portal prompts require a bound school mailbox and trusted prompt sites validate exact sender domains', () => {
  const host = 'admissions.example.edu';
  const unboundMessage = { source: 'mail', senderAddress: 'login@apply.example.edu', text: 'Your temporary PIN is 001234567.' };
  const boundMessage = { ...unboundMessage, text: unboundMessage.text + '\n@admissions.example.edu #001234567' };
  const { code, confidence } = extractCode(unboundMessage.text);
  // Unbound school messages no longer auto-prompt without an explicit trusted site rule.
  assert.equal(portalMatch(unboundMessage, host, code, confidence), false);
  assert.equal(portalMatch(boundMessage, host, code, confidence), true);
  assert.equal(portalMatch(boundMessage, 'student-pages.example.edu', code, confidence), false);
  assert.equal(portalMatch(boundMessage, 'student.admissions.example.edu', code, confidence), false);
  assert.equal(portalMatch({ ...boundMessage, browserPreview: true }, host, code, confidence), false);
  for (const senderAddress of ['login@evilexample.edu', 'sender@example.edu.attacker.test', 'pin@.example.edu', 'login@other.edu', 'Example']) {
    assert.equal(portalMatch({ ...boundMessage, senderAddress }, host, code, confidence), false);
  }
  assert.equal(portalMatch(boundMessage, host + '.attacker.test', code, confidence), false);
  assert.equal(portalMatch(boundMessage, host, code, 'model'), false);
  assert.equal(portalMatch({ ...boundMessage, text: 'Your code is 123456\n@admissions.example.edu #123456' }, host, '123456', 'weak'), false);

  // User-configured trusted prompt sites work for any HTTPS host + exact sender domain, never autoFill.
  assert.equal(canPromptAt('login.harborbank.test'), false);
  assert.equal(canPromptAt('login.harborbank.test', 'harborbank.test'), true);
  assert.equal(canPromptAt('login.harborbank.test', 'singlelabel'), false);
  assert.equal(trustedSiteMatch(unboundMessage, host, code, confidence, 'example.edu'), true);
  const bankMsg = { source: 'gmail', from: 'Harbor Bank <security@mail.harborbank.test>', text: 'Your verification code is 739104.' };
  const bankCode = extractCode(bankMsg.text);
  const trustedRoute = matchDestination(bankMsg, 'login.harborbank.test', bankCode.code, bankCode.confidence, { passive: true, trustedSender: 'harborbank.test' });
  assert.equal(trustedRoute.promptFill, true);
  assert.equal(trustedRoute.autoFill, false);
  assert.equal(matchDestination(bankMsg, 'login.harborbank.test', bankCode.code, bankCode.confidence, { passive: true }), null);
  for (const from of ['security@evilharborbank.test', 'security@harborbank.test.evil.com', 'portal@harborbank.test <attacker@example.org>', 'Harbor Bank']) {
    assert.equal(trustedSiteMatch({ ...bankMsg, from }, 'login.harborbank.test', bankCode.code, bankCode.confidence, 'harborbank.test'), false);
  }
  assert.equal(trustedSiteMatch({ ...bankMsg, browserPreview: true }, 'login.harborbank.test', bankCode.code, bankCode.confidence, 'harborbank.test'), false);
  assert.equal(trustedSiteMatch({ ...bankMsg, text: 'Your code is 739104.' }, 'login.harborbank.test', '739104', 'weak', 'harborbank.test'), false);
  assert.equal(trustedSiteMatch({ ...bankMsg, text: bankMsg.text + '\n@other.test #739104' }, 'login.harborbank.test', bankCode.code, bankCode.confidence, 'harborbank.test'), false);
  const text = 'Your verification code for Example University is 000456.';
  const named = extractCode(text);
  assert.ok(trustedSiteMatch({ source: 'gmail', from: 'Admissions <portal@example.edu>', text }, host, named.code, named.confidence, 'example.edu'));
  assert.equal(trustedSiteMatch({ source: 'gmail', from: 'portal@example.edu <attacker@example.org>', text }, host, named.code, named.confidence, 'example.edu'), false);
});

test('expanded reviewed auth hosts match branded codes accurately', () => {
  for (const [host, text] of [
    ['dash.cloudflare.com', 'Your Cloudflare verification code is 491028.'],
    ['dashboard.stripe.com', 'Stripe: your verification code is 827364.'],
    ['claude.ai', 'Your Anthropic verification code is 615243.'],
    ['linear.app', 'Your Linear login code is 192837.'],
    ['gitlab.com', 'Your GitLab security code is 504938.'],
  ]) {
    assert.equal(canPromptAt(host), true, host);
    const parsed = extractCode(text);
    const route = matchDestination({ source: 'mail', text }, host, parsed.code, parsed.confidence, { passive: true });
    assert.equal(route?.promptFill, true, text);
    assert.equal(route?.autoFill, false, text);
  }
});
