// Bounded local diagnostics. No free-form strings or request/message bodies enter storage.
import fs from 'node:fs';
import path from 'node:path';

export const EVENTS = new Set(['lookup', 'source_read', 'source_status', 'refresh', 'classify', 'scan', 'fill', 'confirmation', 'service']);
const SOURCES = new Set(['messages', 'mail', 'gmail', 'model', 'browser', 'none']);
const OUTCOMES = new Set(['ok', 'found', 'empty', 'error', 'timeout', 'cancelled', 'filled', 'failed', 'shown', 'started']);
const REASONS = new Set(['unavailable', 'permission', 'not_configured', 'not_connected', 'model_unavailable', 'length_mismatch', 'value_rejected', 'stale_target', 'storage_error']);
const SOURCE_EVENTS = new Set(['source_read', 'source_status']);
const MAX_DURATION = 600_000;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const metricKey = (event, source, outcome) => [event, source, outcome].filter(Boolean).join('.');
const METRICS = new Set([...EVENTS].flatMap(event => ['', ...SOURCES].flatMap(source =>
  ['', ...OUTCOMES].map(outcome => metricKey(event, source, outcome)))));
const percentile = (values, p) => values.length ? values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)] : null;

export function cleanEvent(input) {
  if (!input || !EVENTS.has(input.event)) return null;
  const out = { event: input.event };
  if (SOURCES.has(input.source)) out.source = input.source;
  if (OUTCOMES.has(input.outcome)) out.outcome = input.outcome;
  if (REASONS.has(input.reason)) out.reason = input.reason;
  if (Number.isFinite(input.durationMs)) out.durationMs = Math.round(Math.min(MAX_DURATION, Math.max(0, input.durationMs)) * 100) / 100;
  return out;
}

const recordEntries = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
const safeCount = value => Number.isSafeInteger(value) && value >= 0;
const safeDuration = value => Number.isFinite(value) && value >= 0 && value <= MAX_DURATION;
const savedCounts = value => Object.fromEntries(recordEntries(value).filter(([key, count]) => METRICS.has(key) && safeCount(count)));
const utcDay = date => new Date(date).toISOString().slice(0, 10);

function restoreSnapshot(input, now) {
  if (input?.version !== 1) throw new Error('Invalid diagnostics version');
  const validTimestamp = value => safeCount(value) && value <= now;
  const cleanEntry = input => {
    const event = cleanEvent(input);
    return event && validTimestamp(input.at) ? { at: input.at, ...event } : null;
  };
  const timings = {};
  for (const [key, value] of recordEntries(input.timings)) {
    if (!METRICS.has(key) || !safeCount(value?.count) || !value.count || !safeDuration(value.maxMs) ||
        !Number.isFinite(value.totalMs) || value.totalMs < value.maxMs || value.totalMs > MAX_DURATION * value.count ||
        !Array.isArray(value.samples)) continue;
    timings[key] = { count: value.count, totalMs: value.totalMs, maxMs: value.maxMs,
      samples: value.samples.slice(-Math.min(256, value.count)).filter(sample => safeDuration(sample) && sample <= value.maxMs) };
  }
  const daily = recordEntries(input.daily).filter(([day]) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const time = Date.parse(day);
    return Number.isFinite(time) && time <= now && utcDay(time) === day;
  }).sort(([a], [b]) => a.localeCompare(b)).slice(-30);
  const sources = {};
  for (const [key, value] of recordEntries(input.sources)) {
    const entry = cleanEntry(value);
    if (entry?.source === key && SOURCE_EVENTS.has(entry.event)) sources[key] = entry;
  }
  return { version: 1, since: validTimestamp(input.since) ? input.since : now,
    counts: savedCounts(input.counts), timings, daily: Object.fromEntries(daily.map(([day, counts]) => [day, savedCounts(counts)])),
    recent: Array.isArray(input.recent) ? input.recent.slice(-60).map(cleanEntry).filter(Boolean) : [], sources };
}

export function createTelemetry({ home, maxBytes = 131072, now = Date.now } = {}) {
  const directory = path.join(home, 'diagnostics');
  const statsPath = path.join(directory, 'stats.json');
  const logPath = path.join(directory, 'events.jsonl');
  let state = { version: 1, since: now(), counts: {}, timings: {}, daily: {}, recent: [], sources: {} };
  let storageError = false;
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    if (fs.existsSync(statsPath)) {
      const file = fs.lstatSync(statsPath);
      if (!file.isFile() || file.size > MAX_SNAPSHOT_BYTES) throw new Error('Invalid diagnostics file');
      state = restoreSnapshot(JSON.parse(fs.readFileSync(statsPath, 'utf8')), now());
    }
  } catch { storageError = true; }
  let pending = [], timer, queue = Promise.resolve(), dirty = false;

  function record(event, data = {}) {
    const cleaned = cleanEvent({ ...data, event });
    if (!cleaned) return;
    const at = now();
    const key = metricKey(event, cleaned.source, cleaned.outcome);
    state.counts[key] = (state.counts[key] || 0) + 1;
    const day = utcDay(at);
    state.daily[day] ||= {};
    state.daily[day][key] = (state.daily[day][key] || 0) + 1;
    for (const expired of Object.keys(state.daily).sort().slice(0, -30)) delete state.daily[expired];
    if (cleaned.durationMs !== undefined) {
      const timing = state.timings[key] ||= { count: 0, totalMs: 0, maxMs: 0, samples: [] };
      timing.count++; timing.totalMs += cleaned.durationMs;
      timing.maxMs = Math.max(timing.maxMs, cleaned.durationMs);
      timing.samples.push(cleaned.durationMs);
      if (timing.samples.length > 256) timing.samples.shift();
    }
    if (SOURCE_EVENTS.has(event) && cleaned.source) state.sources[cleaned.source] = { ...cleaned, at };
    // Source reads and scans are aggregated without an event per poll in the log.
    if (!['source_read', 'scan'].includes(event)) {
      const entry = { at, ...cleaned };
      state.recent.push(entry);
      state.recent = state.recent.slice(-60);
      pending.push(JSON.stringify(entry) + '\n');
      if (pending.length > 256) pending.shift();
    }
    dirty = true;
    if (!timer) timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, 250).unref();
  }

  function flush() {
    clearTimeout(timer); timer = null;
    if (!dirty) return queue;
    dirty = false;
    const content = JSON.stringify(state);
    const lines = pending.join(''); pending = [];
    queue = queue.then(async () => {
      try {
        await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
        if (lines) {
          const size = await fs.promises.stat(logPath).then(s => s.size).catch(() => 0);
          if (size + Buffer.byteLength(lines) > maxBytes) {
            await fs.promises.rm(logPath + '.3', { force: true });
            for (let i = 2; i >= 1; i--) await fs.promises.rename(logPath + '.' + i, logPath + '.' + (i + 1)).catch(e => { if (e.code !== 'ENOENT') throw e; });
            await fs.promises.rename(logPath, logPath + '.1').catch(e => { if (e.code !== 'ENOENT') throw e; });
          }
          await fs.promises.appendFile(logPath, lines, { mode: 0o600 });
          await fs.promises.chmod(logPath, 0o600);
        }
        await fs.promises.writeFile(statsPath + '.tmp', content, { mode: 0o600 });
        await fs.promises.chmod(statsPath + '.tmp', 0o600);
        await fs.promises.rename(statsPath + '.tmp', statsPath);
        storageError = false;
      } catch { storageError = true; }
    });
    return queue;
  }

  function snapshot() {
    const timings = {};
    for (const [key, value] of Object.entries(state.timings)) {
      const sorted = [...value.samples].sort((a, b) => a - b);
      timings[key] = { count: value.count, meanMs: value.totalMs / value.count, maxMs: value.maxMs,
        p50Ms: percentile(sorted, .5), p95Ms: percentile(sorted, .95), sampleCount: sorted.length };
    }
    const cpu = process.cpuUsage();
    return { version: 1, since: state.since, counts: { ...state.counts }, timings,
      daily: structuredClone(state.daily), recent: state.recent.map(e => ({ ...e })), sources: structuredClone(state.sources), storageHealthy: !storageError,
      process: { uptimeSeconds: Math.floor(process.uptime()), rssMiB: Math.round(process.memoryUsage().rss / 1048576 * 100) / 100, cpuTotalMs: (cpu.user + cpu.system) / 1000 } };
  }
  return { record, snapshot, flush, async close() { clearTimeout(timer); await flush(); } };
}
