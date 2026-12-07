import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, brandTokens, matchesBrand } from '../helper/lib/otp.mjs';
import { textFromAttributedBody } from '../helper/lib/messages.mjs';

test('extractCode: common formats', () => {
  const cases = [
    ['Your GitHub launch code is 482913', '482913'],
    ['G-123456 is your Google verification code.', '123456'],
    ['123456 is your Instagram code. Do not share it.', '123456'],
    ['Use code 8841 to sign in to Uber', '8841'],
    ['Your verification code: 123-456', '123456'],
    ['Discord: Your security code is A1B2C3', 'A1B2C3'],
    ['Enter 55302 to confirm your login', '55302'],
    ['Use the verification code below to complete your action for Northwest Registered Agent LLC 482913 This code will expire in 15 minutes.', '482913'],
  ];
  for (const [text, want] of cases) assert.equal(extractCode(text)?.code, want, text);
});

test('extractCode: rejects non-codes', () => {
  assert.equal(extractCode('Your order of $1234 has shipped'), null);
  assert.equal(extractCode('See you in 2026! Call 555-1234'), null);
  assert.equal(extractCode('Lunch at 12? my number is 4155551234'), null);
  assert.equal(extractCode('This code expires in 10 minutes'), null);
});

test('brand matching', () => {
  assert.deepEqual(brandTokens('accounts.google.com'), ['google']);
  assert.ok(brandTokens('login.microsoftonline.com').includes('microsoft'));
  assert.ok(brandTokens('www.bbc.co.uk').includes('bbc'));
  assert.ok(matchesBrand('G-123456 is your Google code', 'accounts.google.com'));
  assert.ok(!matchesBrand('Your code is 123456', 'accounts.google.com'));
  assert.ok(matchesBrand('Northwest Registered Agent: Your Verification Code', 'id.northwestregisteredagent.com'));
});

test('attributedBody parsing', () => {
  const text = 'Your Acme code is 998877';
  const blob = Buffer.concat([
    Buffer.from('streamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01+', 'latin1'),
    Buffer.from([text.length]),
    Buffer.from(text),
    Buffer.from('\x86\x84\x02iI\x01', 'latin1'),
  ]);
  assert.equal(textFromAttributedBody(blob), text);
});
