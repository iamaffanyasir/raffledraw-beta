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

async function callFunction(name, body) {
  const { data } = await sb.auth.getSession();
  const res = await fetch(`${cfg.supabaseUrl}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify(body),
  }).catch(() => { throw new Error(navigator.onLine ? `Could not reach the server. Is the Edge Function "${name}" deployed?` : 'No internet connection.'); });
  const out = await res.json().catch(() => ({}));
  if (res.status === 404 && !out.error) throw Object.assign(new Error(name === 'fairdraw'
    ? 'The fairdraw Edge Function is not deployed yet. Deploy it, or switch Provably fair draw off in Settings.'
    : `The Edge Function "${name}" is not deployed yet.`), { status: 404 });
  if (!res.ok) throw Object.assign(new Error(out.error || `Server answered ${res.status}.`), { reason: out.reason, status: res.status });
  return out;
}

/** Call the Eventegration Edge Function. */
export const bridge = (action, pin, extra = {}) => callFunction('eventegration', { action, pin, ...extra });

/** Provably fair draw, through the fairdraw Edge Function: action 'draw', or 'redraw' with draw_id. */
export const fairDraw = (action, extra = {}) => callFunction('fairdraw', { action, ...extra });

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

/** A username becomes username@loginDomain (config.js); a full email is used as typed. */
function loginEmail(user) {
  const u = user.trim().toLowerCase();
  return u.includes('@') ? u : `${u}@${window.RAFFLE_CONFIG.loginDomain || 'raffle.local'}`;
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
        .device-login { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; font-family: Inter, system-ui, sans-serif; color: #0e2233;
          background: radial-gradient(900px 600px at 82% 18%, rgba(34,126,194,.16), transparent 60%), radial-gradient(700px 700px at 8% 85%, rgba(35,173,158,.12), transparent 60%), #081a2b; }
        .device-login form { width: min(420px, 90vw); display: flex; flex-direction: column; gap: 12px; padding: 32px; border-radius: 16px; background: #fff; clip-path: polygon(0 0, calc(100% - 40px) 0, 100% 40px, 100% 100%, 0 100%); }
        .device-login h2 { margin: 0; font-family: Archivo, system-ui, sans-serif; font-weight: 800; font-stretch: 110%; text-transform: uppercase; color: #081a2b; }
        .device-login p { margin: 0; font-size: 14px; color: #3e5468; }
        .device-login input { font: inherit; padding: 12px 14px; border-radius: 10px; border: 1.5px solid #dce6ee; background: #fff; color: #0e2233; outline: none; }
        .device-login input:focus { border-color: #23ad9e; box-shadow: 0 0 0 3px rgba(35,173,158,.4); }
        .device-login button { font: inherit; font-family: Archivo, system-ui, sans-serif; font-weight: 600; padding: 15px; border: 0; border-radius: 999px; background: #23ad9e; color: #081a2b; cursor: pointer; }
        .device-login .err { color: #b5452f; min-height: 1.2em; }
      </style>
      <form>
        <h2>Sign in this ${deviceName}</h2>
        <p>Use the raffle username and password. You only need to do this once on each device.</p>
        <input name="user" type="text" placeholder="Username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" required>
        <input name="password" type="password" placeholder="Password" autocomplete="current-password" enterkeyhint="go" required>
        <button>Sign in</button>
        <p class="err"></p>
      </form>`;
    document.body.appendChild(box);
    const form = box.querySelector('form'), err = box.querySelector('.err'), btn = box.querySelector('button');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      btn.disabled = true; btn.textContent = 'Signing in…'; err.textContent = '';
      const { data: d, error } = await sb.auth.signInWithPassword({ email: loginEmail(form.user.value), password: form.password.value });
      btn.disabled = false; btn.textContent = 'Sign in';
      if (error) { err.textContent = /invalid login/i.test(error.message) ? 'Wrong username or password.' : errMsg(error); return; }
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
const ROLE_COLORS = ['#1e9789', '#227ec2', '#124166', '#15706a', '#1b6e96', '#3e5468', '#0e7490', '#2a5f9e']; // the rhicoman.com palette
export function roleColor(role) {
  let h = 0;
  for (const c of String(role || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return ROLE_COLORS[h % ROLE_COLORS.length];
}
/** "Aisha Khan" → "AK". */
export function initials(name) {
  const p = String(name || '').trim().split(/\s+/).filter((w) => w && !/^(dr|prof|mr|mrs|ms|miss|eng|sheikh|sh)\.?$/i.test(w));
  if (!p.length) return '★';
  return ((p[0][0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
