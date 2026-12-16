// Provably fair draw.
//
// The tablet asks this function to draw. It:
//   1. asks the database whether a draw may happen now, which also locks the list of people
//      who can win (if staff did not lock it already) and fingerprints it;
//   2. picks the next drand round after that moment, waits for it (about 3 seconds) and downloads
//      its public random number from drand (https://drand.love, the quicknet beacon);
//   3. hands the number to the database, which checks it and picks the winner by a fixed rule.
// The rule is in supabase/migrations/0005_fair_draw.sql and again in fair.js; verify.html redoes it.
//
// Only this function may draw in fair mode (the database functions are service-role only), so a
// tablet can never pass in a number of its own choosing.
//
// Deploy with JWT verification off (the function checks the session itself):
//   supabase functions deploy fairdraw --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const DRAND = {
  chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971', // quicknet
  genesis: 1692803367,
  period: 3,
  relays: ['https://api.drand.sh', 'https://api2.drand.sh', 'https://drand.cloudflare.com', 'https://api3.drand.sh'],
};
const roundTime = (r: number) => DRAND.genesis + (r - 1) * DRAND.period;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Fail extends Error {
  status: number; reason?: string;
  constructor(status: number, message: string, reason?: string) { super(message); this.status = status; this.reason = reason; }
}

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function call(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Fail(409, error.message, error.hint || undefined);
  return data;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Download one round, trying every relay, until the deadline. */
async function beacon(round: number, deadline: number) {
  while (Date.now() < deadline) {
    for (const relay of DRAND.relays) {
      try {
        const res = await fetch(`${relay}/${DRAND.chain}/public/${round}`, { signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          const b = await res.json();
          if (b.round === round && /^[0-9a-f]{64}$/.test(b.randomness) && /^[0-9a-f]{96}$/.test(b.signature)) return b;
        }
      } catch { /* try the next relay */ }
    }
    await sleep(700);
  }
  throw new Fail(503, 'The public random number (drand) could not be reached. Check the internet and press DRAW again.', 'no-beacon');
}

async function draw(redrawOf: number | null) {
  const prep = await call('raffle_fair_prepare', { p_redraw_of: redrawOf });
  // The database clock decides "after": the first round at least half a second after the list was
  // locked and after this request, and after every round used before.
  const skew = prep.now * 1000 - Date.now();
  const after = Math.max(prep.sealed_at, prep.now) + 0.5;
  let round = Math.ceil((after - DRAND.genesis) / DRAND.period) + 1;
  if (prep.last_round && round <= prep.last_round) round = Number(prep.last_round) + 1;
  const wait = roundTime(round) * 1000 + 300 - (Date.now() + skew);
  if (wait > 0) await sleep(wait);
  const b = await beacon(round, Date.now() + 15000);
  return await call('raffle_fair_draw', {
    p_redraw_of: redrawOf, p_seal_id: prep.seal_id, p_round: round, p_randomness: b.randomness, p_signature: b.signature,
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new Fail(405, 'POST only.');
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: who, error: authError } = await db.auth.getUser(jwt);
    if (authError || !who?.user) throw new Fail(401, 'Sign in on this device first.', 'no-session');

    const body = await req.json().catch(() => ({}));
    switch (body.action) {
      case 'draw': return json(await draw(null));
      case 'redraw': {
        const id = Number(body.draw_id);
        if (!Number.isInteger(id) || id <= 0) throw new Fail(400, 'Which draw?');
        return json(await draw(id));
      }
      default: throw new Fail(400, 'Unknown action.');
    }
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, reason: e.reason }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
});
