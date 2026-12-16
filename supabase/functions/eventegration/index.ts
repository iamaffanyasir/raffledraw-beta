// Eventegration bridge for the raffle.
//
// The Eventegration API answers no browser (no CORS), and its keys must stay on a server.
// So the tablet asks this function, and this function downloads attendees into
// raffle_attendees and raffle_roles, in one of two ways:
//   - Attendees API (preferred): the organiser's API key, set once as the Edge Function secret
//     EVENTEGRATION_API_KEY (Supabase dashboard > Edge Functions > Secrets), or saved from the
//     tablet into raffle_secrets. No browser can read either. Reads each role the key
//     allows, filtered by presence, so the draw can hold only people whose badge was printed
//     (who actually came), and only confirmed (paid or accepted) registrations. Also reads the
//     17 December workshops (add-ons): confirmed workshop registrations, no badge needed.
//     Each person's email becomes a one-way code (HMAC-SHA-256 with a secret salt) so that a
//     person in two lists counts once; the email itself is never stored.
//   - Attendee directory (older): a staff attendee's session token, from an email-code or
//     password sign-in, used when no API key is saved.
//
// Every call needs a signed-in raffle device (Supabase session) AND the staff PIN.
// Deploy with JWT verification off (the function checks the session itself):
//   supabase functions deploy eventegration --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const API = 'https://api-reception.eventegration.com/v1';
const PAGE = 200;      // the attendee directory's maximum page size
const API_PAGE = 500;  // the Attendees API's maximum page sizec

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
// matched loosely. Mobile and phone are never asked for. Email is asked for only to recognise the
// same person in two lists: it is turned into a one-way code at once and never stored.
const norm = (f: string) => f.toLowerCase().replace(/[^a-z0-9]/g, '');
const FIELD = {
  name: ['fullname', 'name', 'attendeename', 'participantname', 'delegatename', 'nameonbadge', 'badgename'],
  first: ['firstname', 'givenname', 'forename'],
  last: ['lastname', 'surname', 'familyname'],
  designation: ['designation', 'jobtitle', 'position', 'title', 'jobdesignation', 'profession', 'speciality', 'specialty'],
  company: ['company', 'companyname', 'organization', 'organisation', 'organizationname', 'organisationname', 'institution', 'hospital', 'employer', 'workplace'],
  country: ['country', 'countryofresidence', 'nationality', 'countryname'],
  email: ['email', 'emailaddress', 'emailid', 'mail'],
};
function pickFields(fields: string[]) {
  const find = (names: string[]) => names.map((n) => fields.find((f) => norm(f) === n)).find(Boolean) ?? null;
  const m = { id: fields.find((f) => norm(f) === 'id') ?? 'id', name: find(FIELD.name), first: find(FIELD.first), last: find(FIELD.last),
    designation: find(FIELD.designation), company: find(FIELD.company), country: find(FIELD.country), email: find(FIELD.email) };
  const ask = [...new Set([m.id, m.name, m.first, m.last, m.designation, m.company, m.country, m.email].filter(Boolean) as string[])];
  return { m, ask };
}

// The 17 December workshops (RHIC 2026 Raffle Draw API guide, v1.0, 16 Dec 2026). Their attendees
// are in the draw with a confirmed workshop registration, without a printed badge. The key can read
// workshops of other days too; those are not downloaded.
const WORKSHOPS: Record<string, string> = {
  ws11_infection_surveillance: 'Optimizing Antimicrobial Therapy Through PK/PD Principles',
  ws15_rehab_sonography: 'Clinical Sonography in Rehabilitation',
  ws35_oncology_nursing: 'Oncology Haematology Nursing Workshop',
  ws36_moral_compass: 'Navigating the Moral Compass',
  ws37_health_communication_ai: 'Strategic Healthcare Communication & AI in the Digital Era',
  ws38_cgm: 'Continuous Glucose Monitoring (CGM) Workshop',
  ws39_finance: 'Financial Sustainability in Healthcare',
  ws40_hyperbaric: 'National Hyperbaric Medicine Centre Workshop',
  ws42_paed_stewardship: 'Pediatric Antimicrobial Stewardship Workshop',
  ws43_prompt_midwifery: 'PROMPT Workshop: Midwifery',
  ws44_pain_medicine: 'Advanced Frontiers in Multidisciplinary Pain Medicine',
  ws45_patient_experience: 'Culturally Competent Patient Experience Workshop',
  ws46_genai_quality: 'Prompt to Performance: Generative AI for Quality Improvements',
  ws47_colorectal_mis: 'Minimally Invasive Approaches to Rectal Lesions',
  ws52: 'Strengthening Hospital Resilience in Oman',
  ws53_disaster_management: 'Disaster Management Workshop',
};
const WORKSHOP_FIELDS = ['id', 'Full Name', 'Designation', 'Company Name', 'Country', 'Email'];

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

/** A one-way code for a person: HMAC-SHA-256 of the trimmed, lower-case email, with a secret salt
 *  kept in raffle_secrets, so the code cannot be checked against a guessed email from outside. */
async function personKeyer(): Promise<(email: unknown) => Promise<string | null>> {
  let salt = await secret('person_salt');
  if (!salt) {
    salt = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await setSecret('person_salt', salt);
  }
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (email) => {
    const e = String(email ?? '').trim().toLowerCase();
    if (!e.includes('@')) return null;
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(e));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
}

async function workshopsOn(): Promise<boolean> { return (await secret('ee_workshops')) !== 'off'; }
async function saveWorkshops(on: unknown) {
  await setSecret('ee_workshops', on ? 'on' : 'off');
  return status();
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
    workshops: await workshopsOn(),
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
  const byKey = new Map<string, any>(), roleOrder: ListInfo[] = [], summary: any[] = [], skipped: string[] = [];
  const keyOf = await personKeyer();
  // Some people typed their email into the name or job box: such a value is dropped, never shown.
  const clean = (v: unknown) => { const t = v == null ? '' : String(v).trim(); return t && !/\S+@\S+\.\S+/.test(t) ? t : null; };
  const row = async (list: string, a: any, m: any) => {
    const name = (m.name && a[m.name]) || [m.first && a[m.first], m.last && a[m.last]].filter(Boolean).join(' ') || null;
    return {
      role: list, attendee_id: String(a?.[m.id] ?? a?.id), name: clean(name),
      designation: m.designation ? clean(a[m.designation]) : null, company: m.company ? clean(a[m.company]) : null,
      country: m.country ? clean(a[m.country]) : null, person_key: m.email ? await keyOf(a[m.email]) : null,
      active: true, synced_at: started,
    };
  };
  // The guide: every list must come back with "confirmed": true, or stop and ask the organiser.
  const mustBeConfirmed = (res: any, what: string) => {
    if (res?.confirmed !== true) throw new Fail(409, `Eventegration did not confirm that ${what} holds only confirmed registrations. Stopped; ask the organiser.`, 'not-confirmed');
  };
  for (const r of md.roles ?? []) {
    if (!r?.role || r.available === false) continue;
    const keyP: Presence = (PRESENCE as readonly string[]).includes(r.presence) ? r.presence : 'all';
    const { ask: presence, got } = presenceFor(keyP, wish);
    const { m, ask } = pickFields(Array.isArray(r.fields) ? r.fields : []);
    roleOrder.push({ role: r.role, kind: 'role', label: null });
    let cursor: string | null = null, count = 0, applied: string = got;
    try {
      for (let page = 0; page < 2000; page++) {
        const q = new URLSearchParams({ limit: String(API_PAGE), fields: ask.join(','), confirmed: 'true' });
        if (presence) q.set('presence', presence);
        if (cursor) q.set('cursor', cursor);
        const res = await keyApi(`/events/${encodeURIComponent(ev)}/registrations/${encodeURIComponent(r.role)}?${q}`, key);
        if (res?.presence) applied = res.presence;
        mustBeConfirmed(res, `role ${r.role}`);
        for (const a of res?.data ?? []) {
          const id = a?.[m.id] ?? a?.id;
          if (id == null || id === '') continue;
          const k = `${r.role}\u0000${id}`;
          if (!byKey.has(k)) count++;
          byKey.set(k, await row(r.role, a, m));
        }
        cursor = res?.next_cursor ?? null;
        if (!cursor) break;
      }
    } catch (e) {
      // A role that is gone (404) or not granted (403) is skipped; anything else stops the refresh.
      if (e instanceof Fail && (e.status === 403 || e.status === 404)) { skipped.push(r.role); roleOrder.pop(); continue; }
      throw e;
    }
    summary.push({ role: r.role, kind: 'role', presence: applied, count, fields: { name: !!(m.name || m.first), designation: !!m.designation, company: !!m.company, country: !!m.country } });
  }

  // 17 December workshops: confirmed registrations, no badge needed. Only those this key may read.
  const workshops = await workshopsOn();
  if (workshops) {
    const { m, ask } = pickFields(WORKSHOP_FIELDS);
    for (const code of (md.addons ?? []).filter((c: unknown) => typeof c === 'string' && WORKSHOPS[c as string])) {
      let cursor: string | null = null, count = 0;
      try {
        for (let page = 0; page < 2000; page++) {
          const q = new URLSearchParams({ limit: String(API_PAGE), fields: ask.join(','), confirmed: 'true' });
          if (cursor) q.set('cursor', cursor);
          const res = await keyApi(`/events/${encodeURIComponent(ev)}/addons/${encodeURIComponent(code)}/registrations?${q}`, key);
          mustBeConfirmed(res, `workshop ${code}`);
          for (const a of res?.data ?? []) {
            const id = a?.id;
            if (id == null || id === '') continue;
            const k = `${code}\u0000${id}`;
            if (!byKey.has(k)) count++;
            byKey.set(k, await row(code, a, m));
          }
          cursor = res?.next_cursor ?? null;
          if (!cursor) break;
        }
      } catch (e) {
        if (e instanceof Fail && (e.status === 403 || e.status === 404)) { skipped.push(code); continue; }
        throw e;
      }
      roleOrder.push({ role: code, kind: 'workshop', label: WORKSHOPS[code] });
      summary.push({ role: code, kind: 'workshop', label: WORKSHOPS[code], presence: 'confirmed', count });
    }
  }
  if (!roleOrder.length) throw new Fail(409, 'The API key gives access to no role of this event. Ask the organiser which roles it includes.', 'no-roles');
  await setSecret('ee_api_roles', JSON.stringify(summary));
  return { byKey, roleOrder, summary, skipped, wish, workshops };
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
    return store([...d.byKey.values()], d.roleOrder, started, { source: 'api', presence: d.wish, summary: d.summary, skipped: d.skipped, workshops: d.workshops });
  }
  const token = await secret('ee_token');
  if (!token) throw new Fail(400, 'Save the Attendees API key first (or sign in to Eventegration).', 'no-token');

  // One list across every published role, 200 at a time. nextCursor is null at the end.
  // Keyed by role + id: the directory can list the same person twice (on two pages, or twice
  // on one), and one upsert must not touch the same row twice.
  const byKey = new Map<string, any>();
  const roleOrder: ListInfo[] = [];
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
      if (!roleOrder.some((x) => x.role === a.role)) roleOrder.push({ role: a.role, kind: 'role', label: null });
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
type ListInfo = { role: string; kind: 'role' | 'workshop'; label: string | null };
async function store(people: any[], roleOrder: ListInfo[], started: string, extra: Record<string, unknown>) {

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
    roleOrder.map((r, i) => ({ role: r.role, kind: r.kind, label: r.label, sort: i, attendee_count: counts.get(r.role) ?? 0 })), { onConflict: 'role' });
  if (error) throw new Fail(500, error.message);

  await db.from('raffle_settings').update({ last_sync_at: started, last_sync_count: people.length }).eq('id', 1);
  // One entry per person: rows with the same person code count once in the draw.
  const persons = new Set(people.map((p) => p.person_key ?? `${p.role}:${p.attendee_id}`)).size;
  return { count: people.length, persons, roles: roleOrder.map((r) => ({ ...r, count: counts.get(r.role) ?? 0 })),
    missingNames: people.filter((p) => !p.name).length, ...extra };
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
      case 'workshops': return json(await saveWorkshops(body.on));
      default: throw new Fail(400, 'Unknown action.');
    }
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, reason: e.reason }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
});
