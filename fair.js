// Provably fair draw: the rule, written once more in plain JavaScript so that anyone can redo it.
// The database does the same steps in supabase/migrations/0005_fair_draw.sql; verify.html uses this file.
// No dependencies: runs in any modern browser, and in Node 20+.

export const DRAND = {
  chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971', // quicknet
  genesis: 1692803367,
  period: 3,
  relays: ['https://api.drand.sh', 'https://api2.drand.sh', 'https://api3.drand.sh', 'https://drand.cloudflare.com'],
};

/** The time (seconds since 1970) of a drand quicknet round. */
export const roundTime = (round) => DRAND.genesis + (round - 1) * DRAND.period;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256Hex(data) {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
}
const fromHex = (h) => new Uint8Array(h.match(/../g).map((b) => parseInt(b, 16)));

/** Byte order, the same as Postgres `collate "C"` on UTF-8 text. */
export function byteCompare(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

/** The list fingerprint: SHA-256 of the sorted keys joined by newlines. */
export const poolHash = (keys) => sha256Hex([...keys].sort(byteCompare).join('\n'));

/** "a3f9 c21e 0b77 41d2": the first 16 characters, as the TV shows them. */
export const shortPrint = (h) => (h || '').slice(0, 16).match(/.{1,4}/g)?.join(' ') ?? '';

/** The winner's index: SHA-256("<randomness>:<draw number>") as a whole number, modulo n. */
export async function pickIndex(randomness, drawNo, n) {
  return Number(BigInt('0x' + (await sha256Hex(`${randomness.toLowerCase()}:${drawNo}`))) % BigInt(n));
}

/** Fetch a round from drand, trying each relay. */
export async function fetchRound(round) {
  let last;
  for (const relay of DRAND.relays) {
    try {
      const res = await fetch(`${relay}/${DRAND.chain}/public/${round}`);
      if (res.ok) return await res.json();
      last = new Error(`${relay} answered ${res.status}`);
    } catch (e) { last = e; }
  }
  throw last ?? new Error('drand could not be reached');
}

/** For quicknet, the randomness is the SHA-256 of the signature. */
export const beaconConsistent = async (b) => (await sha256Hex(fromHex(b.signature))) === b.randomness;

/**
 * Check an audit file from the tablet. Calls report(step) for each check:
 * { ok: boolean, title, detail }. Returns true when every check passed.
 * fetchBeacon(round) is fetchRound by default; tests can pass their own.
 */
export async function verifyAudit(audit, report, fetchBeacon = fetchRound) {
  let all = true;
  const say = (ok, title, detail = '') => { all &&= ok; report({ ok, title, detail }); };

  const { seal, draws } = audit;
  if (!seal?.keys?.length) { say(false, 'The file holds no locked list.'); return false; }
  const sorted = [...seal.keys].sort(byteCompare);
  say(sorted.every((k, i) => k === seal.keys[i]) && new Set(sorted).size === sorted.length,
    'The list is in the fixed order, with nobody twice', `${seal.keys.length} people`);
  const h = await poolHash(seal.keys);
  say(h === seal.pool_hash && seal.keys.length === seal.pool_size,
    'The list matches its fingerprint', `fingerprint ${shortPrint(h)}…`);

  const sealedAt = Date.parse(seal.sealed_at) / 1000;
  const taken = new Set();
  let lastRound = 0;
  for (const d of [...draws].sort((a, b) => a.draw_no - b.draw_no)) {
    const label = `Draw ${d.draw_no}: ${d.winner || d.key}`;
    try {
      const b = await fetchBeacon(d.drand_round);
      const okBeacon = b.round === d.drand_round && b.randomness === d.randomness && b.signature === d.signature
        && await beaconConsistent(b);
      const t = roundTime(d.drand_round);
      const okTime = t > sealedAt && d.drand_round > lastRound;
      const left = sorted.filter((k) => !taken.has(k));
      const idx = await pickIndex(d.randomness, d.draw_no, left.length);
      const okPick = left.length === d.pool_left && idx === d.pick_index && left[idx] === d.key;
      say(okBeacon && okTime && okPick, label, [
        okBeacon ? `drand round ${d.drand_round} is the public number` : `drand round ${d.drand_round} does NOT match the public number`,
        okTime ? `published ${new Date(t * 1000).toISOString().replace('.000', '')}, after the list was locked` : 'the round is NOT after the list was locked',
        okPick ? `the rule picks person ${idx + 1} of ${left.length}: ${left[idx]}` : `the rule picks ${left[idx]} (${idx + 1} of ${left.length}), NOT ${d.key}`,
      ].join(' · '));
    } catch (e) {
      say(false, label, `could not check: ${e.message}`);
    }
    taken.add(d.key);
    lastRound = d.drand_round;
  }
  return all;
}
