const api = globalThis.browser ?? globalThis.chrome;
const $ = id => document.getElementById(id);
const ms = value => Number.isFinite(value) ? `${value < 10 ? value.toFixed(2) : Math.round(value).toLocaleString()} ms` : '—';
const time = value => value ? new Date(value).toLocaleString() : 'Not yet checked';
function row(values) {
  const tr = document.createElement('tr');
  for (const value of values) { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); }
  return tr;
}
async function refresh() {
  $('refresh').disabled = true;
  try {
    const [result, health] = await Promise.all([
      api.runtime.sendMessage({ type: 'performance' }), api.runtime.sendMessage({ type: 'health' }),
    ]);
    if (!result?.ok) throw new Error(result?.reason || 'helper-offline');
    const d = result.data;
    const count = (prefix, outcome) => Object.entries(d.counts).reduce((sum, [key, value]) => sum + (key.startsWith(prefix + '.') && key.endsWith('.' + outcome) ? value : 0), 0);
    $('filled').textContent = count('fill', 'filled').toLocaleString();
    $('failed').textContent = count('fill', 'failed').toLocaleString();
    $('waits').textContent = (d.counts['fill.started'] || 0).toLocaleString();
    $('memory').textContent = `${d.process.rssMiB} MiB`;
    $('period').textContent = `Tracking since ${time(d.since)} · Updated ${new Date().toLocaleTimeString()}`;
    $('process').textContent = `Helper uptime ${Math.floor(d.process.uptimeSeconds / 60)} min · CPU time ${Math.round(d.process.cpuTotalMs)} ms since process start`;
    $('status').textContent = d.storageHealthy ? 'Helper connected · diagnostics saved locally' : 'Helper connected · diagnostics could not be saved to disk';
    $('status').className = d.storageHealthy ? 'muted' : 'warning';
    const sourceRows = ['messages', 'mail', 'gmail'].map(source => {
      const observed = d.sources[source];
      const gmail = health?.data?.gmail;
      const enabled = health?.data?.sources?.[source] !== false;
      let state = !enabled ? 'Disabled' : observed?.outcome || 'Not yet checked';
      if (source === 'gmail' && gmail?.mode === 'direct' && !gmail.api?.connected) state = gmail.api?.configured ? 'Authorization needed' : 'Setup needed';
      return row([source === 'messages' ? 'Messages' : source === 'mail' ? 'Apple Mail' : 'Gmail', state, time(observed?.at)]);
    });
    $('sources').replaceChildren(...sourceRows);
    const names = { source_read: 'Source read', lookup: 'Helper lookup / wait', classify: 'Model', scan: 'Page scan', fill: 'Code box → fill' };
    $('timings').replaceChildren(...Object.entries(d.timings).map(([key, value]) => {
      const [event, ...parts] = key.split('.');
      return row([[names[event] || event, ...parts].join(' / '), value.count.toLocaleString(), ms(value.p50Ms), ms(value.p95Ms), ms(value.meanMs), ms(value.maxMs)]);
    }));
    if (!Object.keys(d.timings).length) $('timings').replaceChildren(row(['No samples yet — use Quick Fill, then refresh.', '—', '—', '—', '—', '—']));
    $('eventRows').replaceChildren(...[...d.recent].reverse().map(e => row([time(e.at), e.event, e.source || '—', e.outcome || '—', ms(e.durationMs), e.reason || '—'])));
  } catch {
    $('status').textContent = 'Could not read diagnostics. Check the helper connection and update Quick Fill if needed.';
    $('status').className = 'warning';
  } finally { $('refresh').disabled = false; }
}
$('refresh').onclick = refresh;
refresh();
