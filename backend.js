// Shared by the TV page (index.html) and the tablet (kiosk.html):
// the Supabase connection, device sign-in, live updates and small helpers.

const cfg = window.RAFFLE_CONFIG;
export const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'raffle-device' },
});

/** A readable message from a Supabase / fetch error. Database functions raise sentences meant to be shown. */
export function errMsg(e) {
  if (!e) return 'Something went wrong.';
  if (!navigator.onLine) return 'No internet connection.';
  return e.message || e.error_description || String(e);
}

/** Call a database function; throws with its message on failure. */
export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw Object.assign(new Error(errMsg(error)), { reason: error.hint });
  return data;
}

/** Call the Eventegration Edge Function. */
export async function bridge(action, pin, extra = {}) {
  const { data } = await sb.auth.getSession();
  const res = await fetch(`${cfg.supabaseUrl}/functions/v1/eventegration`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ action, pin, ...extra }),
  }).catch(() => { throw new Error(navigator.onLine ? 'Could not reach the server. Is the Edge Function deployed?' : 'No internet connection.'); });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `Server answered ${res.status}.`), { reason: body.reason, status: res.status });
  return body;
}

/** Live updates for some tables. onStatus gets 'live' | 'polling' | 'offline'. */
export function watch(tables, onChange, onStatus) {
  let ch = sb.channel(`raffle-${Math.random().toString(36).slice(2, 8)}`);
  for (const table of tables) ch = ch.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => onChange(table, p));
  ch.subscribe((s) => {
    if (s === 'SUBSCRIBED') onStatus?.('live');
    else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') onStatus?.(navigator.onLine ? 'polling' : 'offline');
  });
  addEventListener('offline', () => onStatus?.('offline'));
  addEventListener('online', () => onStatus?.('polling'));
  return ch;
}

/** Resolves once this device has a Supabase session, showing a sign-in form if needed. */
export async function signedIn(deviceName) {
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session;
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'device-login';
    box.innerHTML = `
      <style>
        .device-login { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; background: #07040f; font-family: Poppins, system-ui, sans-serif; color: #fff; }
        .device-login form { width: min(400px, 90vw); display: flex; flex-direction: column; gap: 12px; padding: 28px; border-radius: 18px; background: #1a1030; border: 1px solid rgba(242,193,78,.4); }
        .device-login h2 { margin: 0; font-family: Cinzel, serif; color: #f2c14e; }
        .device-login p { margin: 0; font-size: 14px; color: #cbb8ee; }
        .device-login input { font: inherit; padding: 12px 14px; border-radius: 10px; border: 1px solid rgba(255,255,255,.2); background: rgba(255,255,255,.06); color: #fff; }
        .device-login button { font: inherit; font-weight: 700; padding: 12px; border: 0; border-radius: 10px; background: #f2c14e; color: #3a2300; cursor: pointer; }
        .device-login .err { color: #ff9fb3; min-height: 1.2em; }
      </style>
      <form>
        <h2>Sign in this ${deviceName}</h2>
        <p>Use the raffle device account. You only need to do this once on each device.</p>
        <input name="email" type="email" placeholder="Email" autocomplete="username" required>
        <input name="password" type="password" placeholder="Password" autocomplete="current-password" required>
        <button>Sign in</button>
        <p class="err"></p>
      </form>`;
    document.body.appendChild(box);
    const form = box.querySelector('form'), err = box.querySelector('.err'), btn = box.querySelector('button');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      btn.disabled = true; err.textContent = '';
      const { data: d, error } = await sb.auth.signInWithPassword({ email: form.email.value.trim(), password: form.password.value });
      btn.disabled = false;
      if (error) { err.textContent = errMsg(error); return; }
      box.remove(); resolve(d.session);
    });
  });
}

/** "Aisha Khan" → "Aisha K." when the short style is chosen. */
export function displayName(name, style) {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  if (style !== 'short' || parts.length < 2) return name.trim();
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}
export const roleLabel = (r) => (r || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
export const winnerName = (d, style) => displayName(d.winner_name, style) || `${roleLabel(d.role)} #${d.attendee_id}`;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Keep the screen on (where the browser allows it). */
export function keepAwake() {
  let lock = null;
  const get = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } };
  get();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') get(); });
}

/** A steady colour per role, so a role always looks the same on the TV and the tablet. */
const ROLE_COLORS = ['#1e9789', '#227ec2', '#124166', '#b07a12', '#0e7490', '#2a5f9e', '#3d8f5c', '#9a3b5b']; // RHIC teal, blue, navy + companions
export function roleColor(role) {
  let h = 0;
  for (const c of String(role || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return ROLE_COLORS[h % ROLE_COLORS.length];
}
/** "Aisha Khan" → "AK". */
export function initials(name) {
  const p = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!p.length) return '★';
  return ((p[0][0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
