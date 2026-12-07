// The page's access to the desktop app. Inside Electron this is the preload bridge (window.tradedesk).
// In a plain browser (used only for UI development) it falls back to localStorage and has no live trading.

const memory = new Map();
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return memory.get(k) ?? null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { memory.set(k, v); } },
  remove: (k) => { try { localStorage.removeItem(k); } catch { memory.delete(k); } },
};

const browserFallback = {
  info: async () => ({ version: 'dev', platform: 'browser', testMode: new URLSearchParams(location.search).has('test'), dataFolder: 'browser storage', encryption: false }),
  loadState: async () => store.get('tradedesk.state'),
  saveState: async (text) => { store.set('tradedesk.state', text); return true; },
  saveStateSync: (text) => { store.set('tradedesk.state', text); return true; },
  resetState: async () => { store.remove('tradedesk.state'); return true; },
  openExternal: async (url) => { window.open(url, '_blank', 'noopener'); return true; },
  brokers: {
    list: async () => ({ encryption: false, IN: null, US: null }),
    save: async () => ({ ok: false, message: 'Live trading needs the desktop app.' }),
    remove: async () => ({ encryption: false, IN: null, US: null }),
    request: async () => ({ transportError: 'Live trading needs the desktop app.' }),
    openLogin: async () => false,
  },
};

export const platform = window.tradedesk ?? browserFallback;
export const isDesktop = !!window.tradedesk;
