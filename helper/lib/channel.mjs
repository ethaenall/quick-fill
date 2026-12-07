import { randomBytes, createHash, createDecipheriv, createCipheriv } from 'node:crypto';

// Each boot starts with an empty challenge table. Consume a challenge before
// dispatch, including on failure. Replayed writes cannot survive a restart.
export function localChannel(token, dispatch) {
  if (typeof token !== 'string' || !token) throw Error('Missing helper key');
  const key = createHash('sha256').update(token).digest();
  const challenges = new Map();
  return async (http, res) => {
    const origin = http.headers.origin;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-type', 'application/octet-stream');
    res.setHeader('x-content-type-options', 'nosniff');
    if (http.headers.host !== '127.0.0.1:' + http.socket.localPort ||
        (origin && !/^(?:safari-web-extension|webkit-extension):\/\/[\w-]+$/.test(origin))) {
      return res.writeHead(403).end();
    }
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-headers', 'content-type');
      res.setHeader('vary', 'Origin');
    }
    if (http.method === 'OPTIONS') return res.writeHead(204).end();
    if (http.url === '/challenge' && http.method === 'GET') {
      if (challenges.size >= 128) challenges.delete(challenges.keys().next().value);
      const challenge = randomBytes(24);
      challenges.set(challenge.toString('hex'), performance.now() + 10_000);
      return res.end(challenge);
    }
    const id = /^\/rpc\/([0-9a-f]{48})$/.exec(http.url)?.[1];
    const expiry = challenges.get(id);
    if (!expiry || http.method !== 'POST') return res.writeHead(401).end();
    challenges.delete(id);
    const context = 'QuickFill1:' + id;
    const chunks = [];
    let size = 0;
    for await (const chunk of http) {
      size += chunk.length;
      if (size > 512 * 1024) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    if (performance.now() >= expiry || size < 28) return res.writeHead(401).end();
    const packet = Buffer.concat(chunks, size);
    const requestIV = packet.subarray(0, 12);
    let request;
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, requestIV);
      cipher.setAAD(Buffer.from(context + ':request'));
      cipher.setAuthTag(packet.subarray(-16));
      const clear = Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()]);
      request = JSON.parse(clear.toString('utf8'));
      if (typeof request.url !== 'string' || typeof request.body !== 'string' ||
          !['GET', 'POST'].includes(request.method)) return res.writeHead(400).end();
    } catch { return res.writeHead(401).end(); }
    return dispatch(request, res, (status, data) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context + ':response:' + requestIV.toString('hex')));
      res.end(Buffer.concat([iv, cipher.update(JSON.stringify({status, data})), cipher.final(), cipher.getAuthTag()]));
    });
  };
}
