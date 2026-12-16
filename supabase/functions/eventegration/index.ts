// Eventegration bridge for the raffle.
//
// The Eventegration API answers no browser (no CORS), and its keys must stay on a server.
// So the tablet asks this function, and this function downloads attendees into
// raffle_attendees and raffle_roles, in one of two ways:
//   - Attendees API (preferred): the organiser's API key, set once as the Edge Function secret
//     EVENTEGRATION_API_KEY (Supabase dashboard > Edge Functions > Secrets), or saved from the
//     tablet into raffle_secrets. No browser can read either. Reads each role the key
//     allows, filtered by presence, so the draw can hold only people whose badge was printed
//     (who actually came).
//   - Attendee directory (older): a staff attendee's session token, from an email-code or
//     password sign-in, used when no API key is saved.
//
// Every call needs a signed-in raffle device (Supabase session) AND the staff PIN.
// Deploy with JWT verification off (the function checks the session itself):
//   supabase functions deploy eventegration --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const API = 'https://api-reception.eventegration.com/v1';
const PAGE = 200;      // the attendee directory's maximum page size
const API_PAGE = 500;  // the Attendees API's maximum page size

// Attendees API presence values, and who each one lets in (by the guide's rules).
const PRESENCE = ['all', 'scanned_or_printed', 'scanned', 'printed', 'scanned_and_printed'] as const;
type Presence = typeof PRESENCE[number];
const DEFAULT_PRESENCE: Presence = 'printed';
// Every set a key may narrow to: a key's own presence, plus these.
const NARROWER: Record<Presence, Presence[]> = {
  all: ['scanned_or_printed', 'scanned', 'printed', 'scanned_and_printed'],
  scanned_or_printed: ['scanned', 'printed', 'scanned_and_printed'],
  scanned: ['scanned_and_printed'],
  printed: ['scanned_and_printed'],
  scanned_and_printed: [],
};
const within = (a: Presence, b: Presence) => a === b || NARROWER[b].includes(a); // everyone in a is also in b
/** The presence to ask for: exactly the wish if the key allows it; the key's own set if that is
 *  already inside the wish; otherwise "scanned and printed", which is inside every wish. */
function presenceFor(keyP: Presence, wish: Presence): { ask: Presence | null; got: Presence } {
  if (wish === keyP) return { ask: null, got: keyP };
  if (NARROWER[keyP].includes(wish)) return { ask: wish, got: wish };
  if (within(keyP, wish)) return { ask: null, got: keyP };
  return { ask: 'scanned_and_printed', got: 'scanned_and_printed' };
}

// The API's field names are the event's form labels ("Full Name", "Company", ...), so they are
// matched loosely. Email, mobile and phone are never asked for: the raffle stores no contact details.
const norm = (f: string) => f.toLowerCase().replace(/[^a-z0-9]/g, '');
const FIELD = {
  name: ['fullname', 'name', 'attendeename', 'participantname', 'delegatename', 'nameonbadge', 'badgename'],
  first: ['firstname', 'givenname', 'forename'],
  last: ['lastname', 'surname', 'familyname'],
  designation: ['designation', 'jobtitle', 'position', 'title', 'jobdesignation', 'profession', 'speciality', 'specialty'],
  company: ['company', 'companyname', 'organization', 'organisation', 'organizationname', 'organisationname', 'institution', 'hospital', 'employer', 'workplace'],
  country: ['country', 'countryofresidence', 'nationality', 'countryname'],
};
function pickFields(fields: string[]) {
  const find = (names: string[]) => names.map((n) => fields.find((f) => norm(f) === n)).find(Boolean) ?? null;
  const m = { id: fields.find((f) => norm(f) === 'id') ?? 'id', name: find(FIELD.name), first: find(FIELD.first), last: find(FIELD.last),
    designation: find(FIELD.designation), company: find(FIELD.company), country: find(FIELD.country) };
  const ask = [...new Set([m.id, m.name, m.first, m.last, m.designation, m.company, m.country].filter(Boolean) as string[])];
  return { m, ask };
}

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
async function wishedPresence(): Promise<Presence> {
  const p = await secret('ee_presence');
  return (PRESENCE as readonly string[]).includes(p ?? '') ? p as Presence : DEFAULT_PRESENCE;
}

/** The API key: one saved from the tablet wins; otherwise the Edge Function secret. */
async function apiKey(): Promise<{ key: string; from: 'tablet' | 'server' } | null> {
  const saved = await secret('ee_api_key');
  if (saved) return { key: saved, from: 'tablet' };
  const env = (Deno.env.get('EVENTEGRATION_API_KEY') ?? '').trim();
  return env ? { key: env, from: 'server' } : null;
}

async function status() {
  const { data: s } = await db.from('raffle_settings').select('event_id,last_sync_at,last_sync_count').eq('id', 1).single();
  const k = await apiKey(), lastApi = await secret('ee_api_roles');
  return {
    eventId: s?.event_id ?? null, connected: !!(await secret('ee_token')), account: await account(),
    lastSyncAt: s?.last_sync_at, lastSyncCount: s?.last_sync_count,
    apiKey: k ? { ends: k.key.slice(-4), from: k.from } : null, presence: await wishedPresence(),
    apiRoles: lastApi ? JSON.parse(lastApi) : null,   // from the last API download: role, presence used, count
  };
}

/** GET the Attendees API with the saved key. */
async function keyApi(path: string, key: string) {
  try { return await api(path, { token: key }); }
  catch (e) {
    if (e instanceof Fail && e.status === 401) throw new Fail(401, 'Eventegration refused the API key. Check it with the organiser and save it again.', 'bad-key');
    throw e;
  }
}

/** What a key may read for the event: roles, fields, presence. */
async function meta(key: string) {
  const ev = await eventId();
  try { return { ev, m: await keyApi(`/events/${encodeURIComponent(ev)}/meta`, key) }; }
  catch (e) {
    if (e instanceof Fail && e.status === 404) throw new Fail(404, `Eventegration does not know event ${ev} for this API key.`, 'no-event');
    if (e instanceof Fail && e.status === 403) throw new Fail(403, `This API key has no access to event ${ev}.`, 'no-access');
    throw e;
  }
}

async function saveKey(raw: unknown) {
  const key = String(raw ?? '').trim();
  if (!key) { await setSecret('ee_api_key', null); await setSecret('ee_api_roles', null); return status(); }
  const { m } = await meta(key);   // check it before keeping it
  await setSecret('ee_api_key', key);
  const roles = (m.roles ?? []).filter((r: any) => r.available !== false);
  return { ...(await status()), checked: roles.map((r: any) => ({ role: r.role, presence: r.presence, fields: r.fields })) };
}

async function savePresence(raw: unknown) {
  if (!(PRESENCE as readonly string[]).includes(String(raw))) throw new Fail(400, 'Unknown presence setting.');
  await setSecret('ee_presence', String(raw));
  return status();
}

/** Download every role the API key allows, filtered by presence, into a byKey map. */
async function downloadWithKey(key: string, started: string) {
  const { ev, m: md } = await meta(key);
  const wish = await wishedPresence();
  const byKey = new Map<string, any>(), roleOrder: string[] = [], summary: any[] = [], skipped: string[] = [];
  for (const r of md.roles ?? []) {
    if (!r?.role || r.available === false) continue;
    const keyP: Presence = (PRESENCE as readonly string[]).includes(r.presence) ? r.presence : 'all';
    const { ask: presence, got } = presenceFor(keyP, wish);
    const { m, ask } = pickFields(Array.isArray(r.fields) ? r.fields : []);
    roleOrder.push(r.role);
    let cursor: string | null = null, count = 0, applied: string = got;
    try {
      for (let page = 0; page < 2000; page++) {
        const q = new URLSearchParams({ limit: String(API_PAGE), fields: ask.join(',') });
        if (presence) q.set('presence', presence);
        if (cursor) q.set('cursor', cursor);
        const res = await keyApi(`/events/${encodeURIComponent(ev)}/registrations/${encodeURIComponent(r.role)}?${q}`, key);
        if (res?.presence) applied = res.presence;
        for (const a of res?.data ?? []) {
          const id = a?.[m.id] ?? a?.id;
          if (id == null || id === '') continue;
          const name = (m.name && a[m.name]) || [m.first && a[m.first], m.last && a[m.last]].filter(Boolean).join(' ') || null;
          const k = `${r.role}\u0000${id}`;
          if (!byKey.has(k)) count++;
          byKey.set(k, {
            role: r.role, attendee_id: String(id), name: name ? String(name).trim() : null,
            designation: m.designation ? (a[m.designation] ?? null) : null, company: m.company ? (a[m.company] ?? null) : null,
            country: m.country ? (a[m.country] ?? null) : null, active: true, synced_at: started,
          });
        }
        cursor = res?.next_cursor ?? null;
        if (!cursor) break;
      }
    } catch (e) {
      // A role that is gone (404) or not granted (403) is skipped; anything else stops the refresh.
      if (e instanceof Fail && (e.status === 403 || e.status === 404)) { skipped.push(r.role); roleOrder.pop(); continue; }
      throw e;
    }
    summary.push({ role: r.role, presence: applied, count, fields: { name: !!(m.name || m.first), designation: !!m.designation, company: !!m.company, country: !!m.country } });
  }
  if (!roleOrder.length) throw new Fail(409, 'The API key gives access to no role of this event. Ask the organiser which roles it includes.', 'no-roles');
  await setSecret('ee_api_roles', JSON.stringify(summary));
  return { byKey, roleOrder, summary, skipped, wish };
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
  const started = new Date().toISOString();
  const k = await apiKey();
  if (k) {
    const d = await downloadWithKey(k.key, started);
    return store([...d.byKey.values()], d.roleOrder, started, { source: 'api', presence: d.wish, roles: d.summary, skipped: d.skipped });
  }
  const token = await secret('ee_token');
  if (!token) throw new Fail(400, 'Save the Attendees API key first (or sign in to Eventegration).', 'no-token');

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
  return store(people, roleOrder, started, { source: 'directory' });
}

/** Save a download: upsert the people, retire anyone not in it, refresh the role counts. */
async function store(people: any[], roleOrder: string[], started: string, extra: Record<string, unknown>) {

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
  return { count: people.length, roles: roleOrder.map((role) => ({ role, count: counts.get(role) ?? 0 })), missingNames: people.filter((p) => !p.name).length, ...extra };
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
      case 'apikey': return json(await saveKey(body.key));
      case 'presence': return json(await savePresence(body.presence));
      default: throw new Fail(400, 'Unknown action.');
    }
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, reason: e.reason }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
});
