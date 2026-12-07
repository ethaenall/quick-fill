// Exercise the Chrome/Edge case where a browser process outlives its windows.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bridge } from '../windows/bridge.mjs';

test('the last window ends a Windows mailbox even if another opens immediately', async () => {
  function event() {
    let listener;
    return { addListener(fn) { listener = fn; }, emit(value) { listener(value); } };
  }
  const onCreated = event(), onRemoved = event();
  let disconnects = 0;
  const api = {
    windows: { onCreated, onRemoved, getAll: async () => [{ id: 1 }] },
    runtime: {
      connectNative() {
        const onMessage = event();
        let connected = false;
        return {
          onMessage, onDisconnect: event(),
          postMessage({ action, id }) {
            assert.ok(['session.connect', 'session.status'].includes(action));
            if (action === 'session.connect') connected = true;
            onMessage.emit({ id, ok: true, connected });
          },
          disconnect() { disconnects++; },
        };
      },
    },
  };
  const mailbox = bridge(api);
  assert.equal((await mailbox.manage({ action: 'connect' })).connected, true);
  onCreated.emit({ id: 2, type: 'popup' });
  onRemoved.emit(1);
  assert.equal((await mailbox.manage({ action: 'status' })).connected, true);
  onRemoved.emit(2);
  onCreated.emit({ id: 3, type: 'normal' });
  assert.equal(disconnects, 1);
  assert.equal((await mailbox.manage({ action: 'status' })).connected, false);
  assert.equal((await mailbox.request('/code?host=example.test')).reason, 'no-token');
  await mailbox.manage({ action: 'disconnect' });
});

test('Hello releases a continuously present message and rejects a receipt removed during approval', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const host = 'admissions.fixture.edu';
  const row = {source:'gmail', receivedAt:now, from:'admissions@fixture.edu',
    text:'Your verification code is 045712\n@admissions.fixture.edu #045712'};
  let rows = [row], approve, holdNextListing = false, finishOldListing;
  const ignored = { addListener() {} };
  const mailbox = bridge({
    windows:{onCreated:ignored, onRemoved:ignored, getAll:async () => [{id:1}]},
    runtime:{connectNative() {
      let receive, disconnected;
      return {
        onMessage:{ addListener(fn) { receive = fn; } },
        onDisconnect:{ addListener(fn) { disconnected = fn; } }, disconnect() {},
        postMessage({action,id}) {
          if (action === 'session.connect') receive({id,ok:true,connected:true});
          else if (action === 'session.poll') {
            const listing = rows;
            if (holdNextListing) {
              holdNextListing = false;
              finishOldListing = () => receive({id,ok:true,rows:listing});
            } else receive({id,ok:true,rows:listing});
          } else if (action === 'authorizeCode') approve = () => {
            receive({id,ok:true,authorized:true,automatic:false});
            disconnected();
          };
          else assert.fail('Unexpected action: ' + action);
        },
      };
    }},
  });
  t.after(() => mailbox.manage({action:'disconnect'}));
  const poll = async () => {
    now += 3500;
    const response = await mailbox.request('/code?host=' + host);
    assert.equal(response.ok, true);
    return response.data;
  };
  await mailbox.manage({action:'connect',provider:'gmail'});
  const first = await poll();
  assert.equal(first.code, '045712');
  const same = await poll();
  assert.equal(same.handle, first.handle);
  const allowed = mailbox.unlock('authorizeCode', {host,handle:first.handle});
  approve();
  assert.equal((await allowed).authorized, true);

  const pending = mailbox.unlock('authorizeCode', {host,handle:first.handle});
  holdNextListing = true;
  const oldListing = poll();
  rows = [];
  approve();
  finishOldListing();
  await oldListing;
  assert.equal((await pending).reason, 'expired');
  rows = [row];
  assert.notEqual((await poll()).handle, first.handle);
  assert.equal(mailbox.hasReceipt(first.handle), false);
});
