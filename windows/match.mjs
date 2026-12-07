// Shared Mac rules decide which sites can trigger a prompt. Windows never
// grants unattended insertion, even on an approved sign-in host.
import { extractCode, matchDestination, compareCandidates } from '../helper/lib/otp.mjs';

export function match(rows, host, since, exclude, now = Date.now(), passive = false, trustedSender = '') {
  const candidates = [];
  for (const m of rows.slice(0, 15)) {
    if (
      !['gmail', 'outlook'].includes(m?.source) ||
      !Number.isSafeInteger(m.receivedAt) ||
      m.receivedAt > now ||
      m.receivedAt < since ||
      now - m.receivedAt >= 600000 ||
      typeof m.text !== 'string' ||
      m.text.length > 18000 ||
      typeof m.from !== 'string'
    )
      continue;
    const result = extractCode(m.text);
    if (!result || exclude.includes(result.code)) continue;
    const { code, confidence } = result;
    const destination = matchDestination(m, host, code, confidence, { passive, trustedSender });
    if (!destination) continue;
    candidates.push({
      found: true,
      source: m.source,
      from: m.from,
      receivedAt: m.receivedAt,
      code,
      ...(m.handle ? { handle: m.handle } : {}),
      ...destination,
      autoFill: false,
    });
  }
  candidates.sort(compareCandidates);
  const best = candidates[0];
  if (!best || candidates.some((c) => compareCandidates(c, best) === 0 && c.code !== best.code)) {
    return { found: false };
  }
  return best;
}
