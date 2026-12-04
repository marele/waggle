export function fakeKV({ json = true } = {}) {
  const m = new Map();
  return {
    m,
    get: async (key) => m.has(key) ? (json ? JSON.parse(m.get(key)) : m.get(key)) : null,
    put: async (key, value) => void m.set(key, value),
  };
}
