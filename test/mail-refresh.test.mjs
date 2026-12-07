import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailRefresh } from '../helper/lib/mail.mjs';

test('closed Mail launches hidden before refresh, once across concurrent waiters', async () => {
  let time = 0;
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(cmd);
    if (cmd.endsWith('pgrep')) throw new Error('closed');
    if (cmd.endsWith('open')) assert.deepEqual(args, ['-g', '-j', '-a', 'Mail']);
    return { stdout: '' };
  };
  const refresh = createMailRefresh({ run, now: () => time });
  await Promise.all([refresh.request(1000), refresh.request(1000)]);
  assert.deepEqual(calls, ['/usr/bin/pgrep', '/usr/bin/open', '/usr/bin/osascript']);
  time += 999;
  await refresh.request(1000);
  assert.equal(calls.length, 3);
  time++;
  await refresh.request(1000);
  assert.equal(calls.length, 4);
  assert.equal(refresh.dueIn(3000), 3000);
  assert.equal(refresh.error, null);
});

test('a denied refresh backs off without leaking Mail errors; a later success clears it', async () => {
  let time = 0;
  const events = [];
  const run = async cmd => {
    if (cmd.endsWith('osascript') && !time) throw new Error('-1743 private account');
    return { stdout: '' };
  };
  const refresh = createMailRefresh({ run, now: () => time, report: (...event) => events.push(event) });
  await refresh.request(1000);
  assert.match(refresh.error, /Automation/);
  assert.doesNotMatch(refresh.error, /private/);
  assert.equal(refresh.dueIn(1000), 60000);
  time += 60000;
  await refresh.request(1000);
  assert.equal(refresh.error, null);
  assert.deepEqual(events, [['error', 'permission'], ['ok', undefined]]);
});
