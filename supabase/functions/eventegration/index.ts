// Eventegration bridge for the raffle.
//
// The Eventegration API answers no browser (no CORS) and its attendee directory needs an
// attendee's session token. So the tablet asks this function, and this function:
//   - signs a staff attendee in to Eventegration (email code or password) and keeps the token
//     in raffle_secrets, which no browser can read;
//   - downloads the attendee directory into raffle_attendees and raffle_roles.
//
// Every call needs a signed-in raffle device (Supabase session) AND the staff PIN.
// Deploy with JWT verification off (the function checks the session itself):
//   supabase functions deploy eventegration --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const API = 'https://api-reception.eventegration.com/v1';
const PAGE = 200; // the directory's maximum page size

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

class Fail extends Error {
  constructor(public status: number, message: string, public reason?: string) { super(message); }
}

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function secret(key: string): Promise<string | null> {
  const { data, error } = await db.from('raffle_secrets').select('value').eq('key', key).maybeSingle();
  if (error) throw new Fail(500, error.message);
  return data?.value ?? null;
}
async function setSecret(key: string, value: string | null) {
  const { error } = value === null
    ? await db.from('raffle_secrets').delete().eq('key', key)
    : await db.from('raffle_secrets').upsert({ key, value });
  if (error) throw new Fail(500, error.message);
}
async function eventId(): Promise<string> {
  const { data } = await db.from('raffle_settings').select('event_id').eq('id', 1).single();
  if (!data?.event_id) throw new Fail(400, 'Set the event ID first.', 'no-event');
  return data.event_id;
}

/** Call Eventegration. Its error bodies are `{ error, reason }`, written to be shown as they are. */
async function api(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const res = await fetch(API + path, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 404 && path.startsWith('/app/bootstrap')) throw new Fail(404, 'Eventegration does not know this event ID, or the app API is not switched on for it.', 'no-event');
    throw new Fail(res.status, body?.error ?? `Eventegration answered ${res.status}.`, body?.reason ?? body?.code);
  }
  return body;
}

async function account() {
  const raw = await secret('ee_account');
  return raw ? JSON.parse(raw) : null;
}

// ------------------------------------------------------------------ actions
async function status() {
  const { data: s } = await db.from('raffle_settings').select('event_id,last_sync_at,last_sync_count').eq('id', 1).single();
  return { eventId: s?.event_id ?? null, connected: !!(await secret('ee_token')), account: await account(), lastSyncAt: s?.last_sync_at, lastSyncCount: s?.last_sync_count };
}

async function event() {
  const b = await api(`/app/bootstrap?eventId=${encodeURIComponent(await eventId())}`);
  return { title: b.title, startDate: b.startDate, endDate: b.endDate, venue: b.venue, loginMode: b.auth?.method ?? b.loginMode, attendeeDirectory: !!b.features?.attendeeDirectory };
}

async function signedIn(r: any, email: string) {
  if (!r?.token) throw new Fail(502, 'Eventegration did not return a session.');
  await setSecret('ee_token', r.token);
  await setSecret('ee_account', JSON.stringify({ email, role: r.attendee?.role, name: r.attendee?.name ?? null, at: new Date().toISOString() }));
  return { connected: true, account: await account() };
}

async function sync() {
  const token = await secret('ee_token');
  if (!token) throw new Fail(400, 'Sign in to Eventegration first.', 'no-token');
  const started = new Date().toISOString();

  // One list across every published role, 200 at a time. nextCursor is null at the end.
  // Keyed by role + id: the directory can list the same person twice (on two pages, or twice
  // on one), and one upsert must not touch the same row twice.
  const byKey = new Map<string, any>();
  const roleOrder: string[] = [];
  let offset = 0, published = true;
  for (let page = 0; page < 1000; page++) {
    let r: any;
    try {
      r = await api(`/app/attendees?limit=${PAGE}&offset=${offset}`, { token });
    } catch (e) {
      if (e instanceof Fail && e.status === 401) {
        await setSecret('ee_token', null);
        throw new Fail(401, 'The Eventegration sign-in has expired. Sign in again.', 'token-expired');
      }
      throw e;
    }
    published = r.directoryPublished !== false;
    for (const a of r.attendees ?? []) {
      if (!a?.role || a.id == null) continue;
      if (!roleOrder.includes(a.role)) roleOrder.push(a.role);
      const key = `${a.role}\u0000${a.id}`;
      const prev = byKey.get(key);
      byKey.set(key, {
        role: a.role, attendee_id: String(a.id),
        name: a.name ?? prev?.name ?? null, company: a.company ?? prev?.company ?? null,
        designation: a.designation ?? prev?.designation ?? null, country: a.country ?? prev?.country ?? null,
        active: true, synced_at: started,
      });
    }
    if (r.nextCursor == null || r.nextCursor === '') break;
    const next = Number(r.nextCursor);
    if (!Number.isFinite(next) || next <= offset) break;
    offset = next;
  }

  const people = [...byKey.values()];
  if (!people.length) {
    throw new Fail(409, published
      ? 'The directory came back empty. Check which roles the organiser published.'
      : 'The organiser has not published any role to the attendee directory yet.', 'empty-directory');
  }

  for (let i = 0; i < people.length; i += 1000) {
    const { error } = await db.from('raffle_attendees').upsert(people.slice(i, i + 1000), { onConflict: 'role,attendee_id' });
    if (error) throw new Fail(500, error.message);
  }
  // Anyone not in this download has left the directory: keep their row (for past winners), stop drawing them.
  await db.from('raffle_attendees').update({ active: false }).lt('synced_at', started);

  const counts = new Map<string, number>();
  for (const p of people) counts.set(p.role, (counts.get(p.role) ?? 0) + 1);
  await db.from('raffle_roles').update({ attendee_count: 0 }).neq('role', '');
  // Only these columns: a role's on/off switch survives a refresh. New roles start switched on.
  const { error } = await db.from('raffle_roles').upsert(
    roleOrder.map((role, i) => ({ role, sort: i, attendee_count: counts.get(role) ?? 0 })), { onConflict: 'role' });
  if (error) throw new Fail(500, error.message);

  await db.from('raffle_settings').update({ last_sync_at: started, last_sync_count: people.length }).eq('id', 1);
  return { count: people.length, roles: roleOrder.map((role) => ({ role, count: counts.get(role) })), missingNames: people.filter((p) => !p.name).length };
}

// ------------------------------------------------------------------ entry
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (req.method !== 'POST') throw new Fail(405, 'POST only.');
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: who, error: authError } = await db.auth.getUser(jwt);
    if (authError || !who?.user) throw new Fail(401, 'Sign in on this device first.', 'no-session');

    const body = await req.json().catch(() => ({}));
    if (!body.pin || body.pin !== (await secret('pin'))) throw new Fail(403, 'Wrong PIN.', 'bad-pin');

    const email = String(body.email ?? '').trim().toLowerCase();
    switch (body.action) {
      case 'status': return json(await status());
      case 'event': return json(await event());
      case 'identify':
        return json(await api('/app/login/identify', { body: { eventId: await eventId(), email } }));
      case 'request':
        return json(await api('/app/login/request', { body: { eventId: await eventId(), email, role: body.role } }));
      case 'verify':
        return json(await signedIn(await api('/app/login/verify', { body: { eventId: await eventId(), email, role: body.role, code: String(body.code ?? '').trim() } }), email));
      case 'password':
        return json(await signedIn(await api('/app/login/password', { body: { eventId: await eventId(), email, role: body.role, password: body.password } }), email));
      case 'disconnect':
        await setSecret('ee_token', null); await setSecret('ee_account', null);
        return json({ connected: false });
      case 'sync': return json(await sync());
      default: throw new Fail(400, 'Unknown action.');
    }
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, reason: e.reason }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
});
