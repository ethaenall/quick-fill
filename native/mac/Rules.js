// Runs inside JavaScriptCore in the native mailbox process. Inputs are values,
// never executable source. The build embeds the shared OTP rules alongside it.
function chooseMailboxCandidate(rows, host, since, passive, now, trustedSender = '') {
  if (passive && !canPromptAt(host, trustedSender)) return null;
  const results = [];
  for (const row of rows) {
    if (!Number.isSafeInteger(row.receivedAt) || row.receivedAt < Math.max(since, now - 600000)
        || row.receivedAt > now || typeof row.text !== 'string' || row.text.length > 18000) continue;
    const parsed = extractCode(row.text);
    if (!parsed) continue;
    const match = matchDestination(row, host, parsed.code, parsed.confidence, { passive, trustedSender });
    if (match?.brandMatch) results.push({ ...match, code: parsed.code, source: row.source,
      receivedAt: row.receivedAt, browserPreview: row.browserPreview === true,
      ...(row.source === 'gmail' ? { messageId: row.messageId } : {}) });
  }
  results.sort(compareCandidates);
  const best = results[0];
  return best && !results.some(r => compareCandidates(best, r) === 0 && r.code !== best.code) ? best : null;
}
