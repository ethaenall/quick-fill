// A transaction-level IndexedDB fixture for background tests that run without a browser.
export function privateDatabase() {
  const records = new Map();
  return {
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          createObjectStore() {},
          transaction() {
            const tx = { objectStore: () => ({
              get(key) {
                const result = structuredClone(records.get(key));
                queueMicrotask(() => tx.oncomplete());
                return { result };
              },
              put(value, key) {
                records.set(key, structuredClone(value));
                queueMicrotask(() => tx.oncomplete());
                return { result: key };
              },
            }) };
            return tx;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  };
}
