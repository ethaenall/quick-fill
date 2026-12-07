import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { isAbsolute } from 'node:path';
import { groundedModelCode } from './otp.mjs';

export const FIELD_LABELS = [
  'email', 'firstName', 'lastName', 'fullName', 'username', 'phone',
  'street', 'address2', 'city', 'state', 'zip', 'country', 'company',
  'dob', 'dobDay', 'dobMonth', 'dobYear', 'otp', 'unknown',
];

const MODEL_ORIGIN = /^https:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/i;
const MAX_REPLY_BYTES = 65_536;
const DESCRIPTOR_TEXT = ['name', 'idAttr', 'placeholder', 'label', 'aria', 'type', 'autocomplete', 'inputmode'];

export function modelDescriptors(fields) {
  if (!Array.isArray(fields) || fields.length > 12) return null;
  const ids = new Set();
  const descriptors = [];
  for (const field of fields) {
    if (!field || typeof field !== 'object' || typeof field.id !== 'string' || !/^(?:[0-9]|1[01])$/.test(field.id) || ids.has(field.id)) return null;
    ids.add(field.id);
    const descriptor = { id: field.id };
    for (const key of DESCRIPTOR_TEXT) {
      if (!Object.hasOwn(field, key)) continue;
      if (typeof field[key] !== 'string' || field[key].length > 160) return null;
      descriptor[key] = field[key];
    }
    if (Object.hasOwn(field, 'maxlength')) {
      if (!Number.isSafeInteger(field.maxlength) || field.maxlength < 0 || field.maxlength > 1024) return null;
      descriptor.maxlength = field.maxlength;
    }
    descriptors.push(descriptor);
  }
  return descriptors;
}

function modelChat(cfg) {
  if (typeof cfg.url !== 'string' || cfg.url !== cfg.url.trim() || !MODEL_ORIGIN.test(cfg.url)) throw new Error('Expected an HTTPS loopback model URL');
  const endpoint = new URL(cfg.url);
  const api = cfg.api ?? 'ollama';
  if (!['ollama', 'openai'].includes(api) || typeof cfg.model !== 'string' || !cfg.model.trim()) throw new Error('Invalid local model settings');
  if (typeof cfg.certificateFile !== 'string' || !isAbsolute(cfg.certificateFile)) throw new Error('Expected a local model certificate');
  const certificate = new X509Certificate(readFileSync(cfg.certificateFile));
  const now = Date.now();
  const host = endpoint.hostname.replace(/^\[|\]$/g, '');
  if (!certificate.checkIP(host) || !certificate.checkIssued(certificate) || !certificate.verify(certificate.publicKey) ||
      now < Date.parse(certificate.validFrom) || now >= Date.parse(certificate.validTo)) throw new Error('Invalid local model certificate');
  const ollama = api === 'ollama';
  endpoint.pathname = ollama ? '/api/chat' : '/v1/chat/completions';
  const ca = certificate.toString();
  const fingerprint = certificate.fingerprint256;

  return async (system, user, timeoutMs) => {
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
    const body = JSON.stringify({ model: cfg.model, stream: false, messages, ...(ollama ? {
      think: false, format: 'json', keep_alive: cfg.keepAlive ?? '30s', options: { temperature: 0, num_predict: 400 },
    } : {
      response_format: { type: 'json_object' }, temperature: 0, max_tokens: 400,
    }) });
    const res = await new Promise((resolve, reject) => {
      const req = request(endpoint, {
        method: 'POST',
        agent: false,
        ca,
        rejectUnauthorized: true,
        checkServerIdentity(_hostname, peer) {
          // The configured certificate's IP subject alternative name was checked above.
          if (peer.fingerprint256 !== fingerprint) return new Error('Unexpected local model certificate');
        },
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        signal: AbortSignal.timeout(timeoutMs),
      }, resolve);
      req.once('error', reject);
      // The model service must prove possession of the pinned TLS key before any prompt is written.
      req.once('socket', socket => socket.once('secureConnect', () => req.end(body)));
    });
    const data = await modelReply(res);
    const message = ollama ? data.message : data.choices?.[0]?.message;
    return JSON.parse(message?.content || '{}');
  };
}

async function modelReply(res) {
  if (res.statusCode < 200 || res.statusCode >= 300 || Number(res.headers['content-length']) > MAX_REPLY_BYTES) {
    res.destroy();
    throw new Error('Invalid model response');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res) {
    bytes += chunk.byteLength;
    if (bytes > MAX_REPLY_BYTES) throw new Error('Model response too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

export function createLocalModel(cfg) {
  if (cfg?.enabled !== true) return { status: 'off' };
  try {
    const chat = modelChat(cfg);
    return { status: 'configured', name: cfg.model, classify: fields => classifyFields(chat, fields) };
  } catch {
    return { status: 'needs_authenticated_setup' };
  }
}

async function classifyFields(chat, fields) {
  const system =
    'You label HTML form inputs. Reply with JSON {"fields":{"<id>":"<label>"}}. ' +
    `Allowed labels: ${FIELD_LABELS.join(', ')}. ` +
    'Use "otp" for one-time / verification / 2FA code boxes. Use "unknown" if unsure.';
  const out = await chat(system, JSON.stringify(fields), 25_000);
  const result = {};
  for (const { id } of fields) {
    if (!Object.hasOwn(out?.fields ?? {}, id)) continue;
    const label = out.fields[id];
    result[id] = FIELD_LABELS.includes(label) ? label : 'unknown';
  }
  return result;
}

export async function extractCodeLLM(cfg, text) {
  if (cfg.enabled !== true || cfg.allowMessages !== true) return null;
  const chat = modelChat(cfg);
  const system =
    'Extract the login/verification/one-time code from the message. ' +
    'Reply with JSON {"code": "<code or null>"}. Ignore phone numbers, amounts, dates and order numbers.';
  const excerpt = String(text).slice(0, 800);
  const out = await chat(system, excerpt, 15_000);
  const code = typeof out.code === 'string' ? out.code.trim() : '';
  if (!groundedModelCode(excerpt, code)) return null;
  return excerpt === text ? code : groundedModelCode(text, code);
}
