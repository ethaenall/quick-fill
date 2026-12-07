// The signed popup runs in a normal Safari frame with synthetic extension APIs.
globalThis.fixtureLookups = 0;
globalThis.browser = {
  tabs: {
    query: async () => [{ id: 1, url: 'https://portal.firgrove.test/unknown-form' }],
    sendMessage: async () => ({ ok: false, reason: 'no-code-box' }),
  },
  runtime: {
    async sendMessage({ type }) {
      if (type === 'findCodeForPopup') globalThis.fixtureLookups++;
      if (type === 'getSettings') return { disabledHosts: [] };
      if (type === 'health') return { ok: true, data: { sources: {}, gmail: {} } };
      return { ok: true, found: false };
    },
  },
  storage: { local: { get: async () => ({
    stats: { codes: 3, fields: 5, passwords: 4, since: Date.now() - 14 * 86_400_000 },
  }) } },
};
