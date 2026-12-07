import '../extension/channel.js';

// All credentials passed by fixtures are synthetic. Exercise the same channel
// as Safari, except in tests that deliberately use an unauthenticated client.
export function fixtureRequest(resource, init = {}) {
  const token = init.headers?.['x-autofill-token'];
  if (!token || init.headers.origin) return fetch(resource, init);
  const url = new URL(resource);
  return QuickFillChannel.request({ helperUrl: url.origin, token }, url.pathname + url.search, init);
}
