// TradeDesk desktop: main process.
//
// - Serves the UI from the app's own files over a private app:// scheme (no remote content, strict CSP).
// - Saves paper-trading state as JSON in the user's app-data folder, written atomically.
// - Holds the live-trading backend URL and app token. The token is encrypted with Electron safeStorage
//   (Windows DPAPI) and never reaches the page: the page asks this process to call the backend for it.

const { app, BrowserWindow, ipcMain, safeStorage, shell, protocol, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

if (process.env.TRADEDESK_USER_DATA) app.setPath('userData', path.resolve(process.env.TRADEDESK_USER_DATA));
const TEST_MODE = process.env.TRADEDESK_TEST === '1';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const UI_ROOT = path.join(__dirname, 'src');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
  + "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

const dataFile = (name) => path.join(app.getPath('userData'), name);

/** Writes via a temporary file and a rename, so a crash mid-save can't leave a half-written file. */
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      // Windows can briefly lock a file (antivirus, indexer). Retry a few times.
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// ---------- Broker configuration (backend URL + encrypted app token) ----------

const MARKETS = ['IN', 'US'];
const sessionTokens = new Map(); // used only if the OS can't encrypt; never written to disk

function loadBrokerConfig() {
  try { return JSON.parse(readText(dataFile('broker.json')) ?? '{}') ?? {}; } catch { return {}; }
}

function saveBrokerConfig(config) {
  writeAtomic(dataFile('broker.json'), JSON.stringify(config, null, 2));
}

function validateBackendURL(text) {
  let url;
  try { url = new URL(String(text ?? '').trim()); } catch { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password) return null;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return url.origin + url.pathname.replace(/\/+$/, '');
  return null;
}

function tokenFor(market, entry) {
  if (entry?.token) {
    try { return safeStorage.decryptString(Buffer.from(entry.token, 'base64')); } catch { return null; }
  }
  return sessionTokens.get(market) ?? null;
}

function publicBrokerConfig() {
  const config = loadBrokerConfig();
  const out = { encryption: safeStorage.isEncryptionAvailable() };
  for (const market of MARKETS) {
    const entry = config[market];
    out[market] = entry ? { broker: entry.broker, backendURL: entry.backendURL, hasToken: !!tokenFor(market, entry) } : null;
  }
  return out;
}

ipcMain.handle('broker:list', () => publicBrokerConfig());

ipcMain.handle('broker:save', (_event, { market, broker, backendURL, token }) => {
  if (!MARKETS.includes(market)) return { ok: false, message: 'Unknown market' };
  const url = validateBackendURL(backendURL);
  if (!url) return { ok: false, message: 'Use https:// for a remote backend. Plain http:// is allowed only for 127.0.0.1 (this computer).' };
  const config = loadBrokerConfig();
  const previous = config[market];
  const entry = { broker: String(broker), backendURL: url, token: previous?.backendURL === url ? previous?.token ?? null : null };
  const newToken = typeof token === 'string' ? token.trim() : '';
  if (newToken) {
    if (safeStorage.isEncryptionAvailable()) {
      entry.token = safeStorage.encryptString(newToken).toString('base64');
      sessionTokens.delete(market);
    } else {
      entry.token = null;
      sessionTokens.set(market, newToken);
    }
  } else if (previous?.backendURL !== url) {
    sessionTokens.delete(market);
  }
  config[market] = entry;
  saveBrokerConfig(config);
  return { ok: true, ...publicBrokerConfig() };
});

ipcMain.handle('broker:remove', (_event, market) => {
  const config = loadBrokerConfig();
  delete config[market];
  sessionTokens.delete(market);
  saveBrokerConfig(config);
  return publicBrokerConfig();
});

/** Calls the backend on the page's behalf. Only /v1/markets/<market>/… on the configured backend is reachable. */
ipcMain.handle('broker:request', async (_event, { market, method, path: apiPath, query, body }) => {
  const entry = loadBrokerConfig()[market];
  if (!MARKETS.includes(market) || !entry) return { status: 404, body: { error: { message: 'No backend configured for this market' } } };
  if (!['GET', 'POST', 'DELETE'].includes(method)) return { status: 400, body: { error: { message: 'Bad method' } } };
  if (typeof apiPath !== 'string' || !apiPath.startsWith(`/v1/markets/${market}/`) || apiPath.includes('..')) {
    return { status: 400, body: { error: { message: 'Bad path' } } };
  }
  const token = tokenFor(market, entry);
  if (!token) return { status: 401, body: { error: { message: 'Enter the app token from your backend configuration.' } } };
  const url = new URL(entry.backendURL + apiPath);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const init = { method, headers, signal: AbortSignal.timeout(15000), redirect: 'error' };
  if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? 'The request timed out' : (error?.cause?.code || error?.message || 'Network error');
    return { transportError: String(reason) };
  }
  let text;
  try { text = await response.text(); } catch (error) { return { transportError: `Connection lost while reading the reply (${error.message})` }; }
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: response.status, body: parsed };
});

/** Opens the backend's Kite login page in the user's browser (once a day for Zerodha). */
ipcMain.handle('broker:openLogin', async (_event, market) => {
  const entry = loadBrokerConfig()[market];
  if (!entry) return false;
  await shell.openExternal(`${entry.backendURL}/v1/auth/kite/login`);
  return true;
});

ipcMain.handle('shell:openExternal', async (_event, url) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    await shell.openExternal(parsed.toString());
    return true;
  } catch {
    return false;
  }
});

// ---------- Paper-trading state ----------

ipcMain.handle('state:load', () => readText(dataFile('state.json')));
ipcMain.handle('state:save', (_event, text) => {
  if (typeof text !== 'string' || text.length > 50 * 1024 * 1024) return false;
  writeAtomic(dataFile('state.json'), text);
  return true;
});
ipcMain.on('state:saveSync', (event, text) => {
  try {
    if (typeof text === 'string') writeAtomic(dataFile('state.json'), text);
    event.returnValue = true;
  } catch {
    event.returnValue = false;
  }
});
ipcMain.handle('state:reset', () => {
  try { fs.rmSync(dataFile('state.json'), { force: true }); } catch { /* already gone */ }
  return true;
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  testMode: TEST_MODE,
  dataFolder: app.getPath('userData'),
  encryption: safeStorage.isEncryptionAvailable(),
}));

// ---------- Window ----------

function createWindow() {
  const win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640, title: 'TradeDesk', backgroundColor: '#0f1218',
    show: false, autoHideMenuBar: true, icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false, devTools: !app.isPackaged || TEST_MODE,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://tradedesk/')) event.preventDefault();
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL('app://tradedesk/ui/index.html');
  return win;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', async (request) => {
      const url = new URL(request.url);
      if (url.host !== 'tradedesk') return new Response('Not found', { status: 404 });
      const file = path.normalize(path.join(UI_ROOT, decodeURIComponent(url.pathname)));
      if (!file.startsWith(UI_ROOT + path.sep)) return new Response('Not found', { status: 404 });
      try {
        const data = await fs.promises.readFile(file);
        return new Response(data, {
          headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP },
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
