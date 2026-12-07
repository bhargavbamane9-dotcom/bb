// Money and price arithmetic on JS numbers, rounded the way decimal arithmetic would round.
//
// Every value is first cleaned to 15 significant digits, which removes binary floating-point noise
// (1530.05 / 0.05 = 30601.000000000004 becomes 30601), then scaled by moving the decimal point in its
// string form, so 1.005 rounds to 1.01 exactly as it would on paper.

function shift(value, places) {
  const [mantissa, exponent] = String(value).split('e');
  return Number(`${mantissa}e${(exponent ? Number(exponent) : 0) + places}`);
}

export function clean(value) {
  return Number.isFinite(value) ? Number(value.toPrecision(15)) : value;
}

/** Rounds to `scale` decimal places. mode: 'plain' (half away from zero), 'up' (ceiling), 'down' (floor). */
export function round(value, scale = 2, mode = 'plain') {
  if (!Number.isFinite(value)) return value;
  const scaled = shift(clean(value), scale);
  let r;
  if (mode === 'up') r = Math.ceil(scaled);
  else if (mode === 'down') r = Math.floor(scaled);
  else r = Math.sign(scaled) * Math.round(Math.abs(scaled));
  const out = shift(r, -scale);
  return out === 0 ? 0 : out;
}

/** Rounds to a multiple of `tick` (0.05 for NSE options, 0.25 for ES futures…). */
export function roundToTick(value, tick, mode = 'plain') {
  if (!(tick > 0)) return value;
  const units = round(value / tick, 0, mode);
  return round(units * tick, 6);
}

export function isMultipleOfTick(value, tick) {
  if (!(tick > 0)) return true;
  return roundToTick(value, tick) === round(value, 6);
}

/** Number of decimal places a value needs (0.05 → 2, 0.25 → 2, 0.1 → 1, 1 → 0). */
export function decimalPlaces(value) {
  const s = String(clean(Math.abs(value)));
  if (s.includes('e-')) return Math.min(8, Number(s.split('e-')[1]) + ((s.split('e')[0].split('.')[1] || '').length));
  return Math.min(8, (s.split('.')[1] || '').length);
}

/** Parses user input such as "1,530.05" or "1530.05". Returns NaN when it is not a number. */
export function parseNumber(text) {
  if (typeof text === 'number') return text;
  const s = String(text ?? '').trim().replace(/,/g, '');
  if (!/^-?\d*\.?\d+$|^-?\d+\.$/.test(s)) return NaN;
  return Number(s);
}
