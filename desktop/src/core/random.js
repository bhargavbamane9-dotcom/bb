// Deterministic random numbers (SplitMix64), saved with the simulator so prices continue after a restart and tests
// are reproducible.

const MASK = (1n << 64n) - 1n;

export class SeededRandom {
  constructor(seed = 42, spare = null) {
    this.state = BigInt.asUintN(64, BigInt(seed));
    this.spare = spare;
  }

  static fromJSON(json) {
    if (!json || json.state === undefined) return null;
    return new SeededRandom(BigInt(json.state), json.spare ?? null);
  }

  toJSON() {
    return { state: this.state.toString(), spare: this.spare };
  }

  next() {
    this.state = (this.state + 0x9E3779B97F4A7C15n) & MASK;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & MASK;
    z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & MASK;
    return z ^ (z >> 31n);
  }

  /** Uniform in (0, 1). */
  nextUnit() {
    const v = Number(this.next() >> 11n) / 2 ** 53;
    return Math.min(Math.max(v, 1e-12), 1 - 1e-12);
  }

  /** Standard normal sample (Box–Muller). */
  nextGaussian() {
    if (this.spare !== null) {
      const s = this.spare;
      this.spare = null;
      return s;
    }
    const u1 = this.nextUnit();
    const u2 = this.nextUnit();
    const radius = Math.sqrt(-2 * Math.log(u1));
    const angle = 2 * Math.PI * u2;
    this.spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  }
}

/** A random 64-bit seed from the platform's secure generator. */
export function randomSeed() {
  const words = new Uint32Array(2);
  globalThis.crypto.getRandomValues(words);
  return (BigInt(words[0]) << 32n) | BigInt(words[1]) || 1n;
}
