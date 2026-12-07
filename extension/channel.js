// Shared by Safari and the setup CLI. Only the ciphertext travels over loopback.
globalThis.QuickFillChannel = (() => {
  const utf8 = new TextEncoder();
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

  function address(port) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid local port');
    return 'http://127.0.0.1:' + port;
  }

  async function bytes(response, limit) {
    if (!response.ok) throw Error('Helper unavailable');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw Error('Invalid helper response');
      }
      chunks.push(value);
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  }

  async function request({helperUrl, token}, path, init = {}) {
    if (helperUrl !== address(Number(new URL(helperUrl).port)) || typeof token !== 'string' || !token) {
      throw Error('Invalid helper settings');
    }
    const options = { redirect: 'error', credentials: 'omit', cache: 'no-store', signal: init.signal };
    const challenge = hex(await bytes(await fetch(helperUrl + '/challenge', options), 24));
    if (challenge.length !== 48) throw Error('Invalid challenge');
    const secret = await crypto.subtle.digest('SHA-256', utf8.encode(token));
    const key = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const context = 'QuickFill1:' + challenge;
    const payload = JSON.stringify({ url: path, method: init.method || 'GET', body: init.body || '' });
    const encrypted = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: utf8.encode(context + ':request'),
    }, key, utf8.encode(payload));
    const response = await fetch(helperUrl + '/rpc/' + challenge, {
      ...options, method: 'POST', body: new Blob([iv, encrypted]),
    });
    if (response.status === 401) return new Response('{}', {status: 401});
    const packet = await bytes(response, 512 * 1024);
    const plaintext = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: packet.subarray(0, 12),
      additionalData: utf8.encode(context + ':response:' + hex(iv)),
    }, key, packet.subarray(12));
    const {status, data} = JSON.parse(new TextDecoder().decode(plaintext));
    return new Response(JSON.stringify(data), {status});
  }
  return { address, request };
})();
