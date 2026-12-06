import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

/** Error categories the app understands. `unknown` means the order may or may not have reached the broker. */
export class BrokerError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind; // 'rejected' | 'unknown' | 'session' | 'not_found' | 'permission' | 'duplicate'
    this.status = status;
  }
}

export const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** fetch with a timeout; network failures and timeouts become BrokerError('unknown'). */
export async function request(fetchImpl, url, options = {}, timeoutMs = 10_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    throw new BrokerError('unknown', `Network error talking to broker: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export function loadEnv(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

export class JsonFile {
  constructor(path, fallback) {
    this.path = path;
    this.value = fallback;
    if (path && existsSync(path)) {
      try { this.value = JSON.parse(readFileSync(path, 'utf8')); } catch { /* keep fallback */ }
    }
  }
  save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.value, null, 2));
    renameSync(tmp, this.path);
  }
}

/** Minimal CSV line parser that handles quoted fields with commas and doubled quotes. */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthLabel = (y, m) => `${MONTHS[m - 1]} ${y}`;

/** A wall-clock time in a time zone → ISO UTC string. India has no DST; US Eastern does. */
export function zonedISO(dateStr, hh, mm, timeZone) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  let guess = Date.UTC(y, mo - 1, d, hh, mm);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(guess));
    const get = (t) => Number(parts.find((p) => p.type === t).value) % (t === 'hour' ? 24 : 1e9);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    guess += Date.UTC(y, mo - 1, d, hh, mm) - asUTC;
  }
  return new Date(guess).toISOString();
}

/** Next 06:00 IST, when Kite access tokens expire. */
export function nextKiteExpiry(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  let expiry = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 6, 0) - 5.5 * 3600_000;
  if (expiry <= now.getTime()) expiry += 24 * 3600_000;
  return new Date(expiry).toISOString();
}
