// Staff tablet: starts draws on the TV, redraws absent winners, and (behind the PIN)
// manages roles, prizes, winners, the Eventegration sign-in and display settings.
import { EVENT, PRIZES } from './prizes.js';
import { sb, rpc, bridge, watch, signedIn, winnerName, roleLabel, esc, errMsg, keepAwake } from './backend.js';

const $ = (id) => document.getElementById(id);
$('eventTitle').textContent = EVENT.title;
$('eventSub').textContent = EVENT.subtitle.replace(/✦/g, '').trim();
document.title = `${EVENT.title} · Control`;

let stats = null, settings = null, drawing = false, message = { text: 'Connecting…', err: false }, msgTimer;

// ------------------------------------------------------------------ main screen
function say(text, err = false, ms = 0) {
  message = { text, err };
  clearTimeout(msgTimer);
  if (ms) msgTimer = setTimeout(() => { message = { text: '', err: false }; render(); }, ms);
  render();
}

function render() {
  const btn = $('drawBtn'), label = $('drawLabel');
  let block = '';
  if (!stats) block = 'Connecting…';
  else if (stats.busy || drawing) block = 'busy';
  else if (!stats.screen_online) block = 'The TV screen is not connected.';
  else if (!stats.prizes_total) block = 'No prizes loaded. Open the staff menu → Prizes → Reset raffle.';
  else if (!stats.prizes_left) block = 'All prizes have been given out.';
  else if (!stats.eligible) block = stats.attendees ? 'Nobody left to draw. Switch on more roles in the staff menu.' : 'No attendees yet. Open the staff menu → Roles → Refresh attendee list.';

  btn.disabled = !!block;
  btn.classList.toggle('busy', block === 'busy');
  label.textContent = block === 'busy' ? 'DRAWING…' : 'DRAW';

  const m = $('message');
  if (block === 'busy') { m.textContent = 'Look at the screen!'; m.className = 'message'; }
  else if (message.text) { m.textContent = message.text; m.className = `message${message.err ? ' err' : ''}`; }
  else { m.textContent = block || 'Ready. Press DRAW.'; m.className = `message${block ? ' err' : ''}`; }

  const pill = $('screenPill');
  pill.textContent = stats?.screen_online ? 'TV connected' : 'TV not connected';
  pill.className = `pill ${stats?.screen_online ? 'ok' : 'bad'}`;

  if (stats) $('stats').textContent = `${stats.eligible.toLocaleString()} attendees can still win · ${stats.prizes_left} of ${stats.prizes_total} prizes left`;

  const d = stats?.last_draw;
  $('lastCard').classList.toggle('hidden', !d);
  if (d) {
    $('lastNo').textContent = `· No. ${String(d.draw_no).padStart(4, '0')}`;
    $('lastName').textContent = winnerName(d, 'full');
    $('lastCompany').textContent = [d.winner_company, roleLabel(d.role)].filter(Boolean).join(' · ');
    $('lastPrize').textContent = `${d.prize_emoji} ${d.prize_name}`;
    const canRedraw = d.status === 'done' && !stats.busy && !drawing;
    $('redrawBtn').hidden = !canRedraw;
  }
}

let refreshing = false, again = false;
async function refresh() {
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    stats = await rpc('raffle_stats');
    if (message.text === 'Connecting…') message = { text: '', err: false };
  } catch (e) {
    if (!stats) message = { text: errMsg(e), err: true };
  } finally {
    refreshing = false;
    render();
    if (again) { again = false; refresh(); }
  }
}

$('drawBtn').addEventListener('click', async () => {
  if (drawing) return;
  drawing = true; say('');
  try {
    await rpc('raffle_draw');
  } catch (e) {
    say(e.message, true, 6000);
  } finally {
    drawing = false;
    await refresh();
  }
});

$('redrawBtn').addEventListener('click', async () => {
  const d = stats?.last_draw;
  if (!d) return;
  if (!(await ask(`Mark ${winnerName(d, 'full')} as not here and draw a new winner for ${d.prize_name}?`))) return;
  drawing = true; render();
  try { await rpc('raffle_redraw', { p_draw_id: d.id }); }
  catch (e) { say(e.message, true, 6000); }
  finally { drawing = false; await refresh(); }
});

// ------------------------------------------------------------------ small dialogs
function ask(text) {
  return new Promise((resolve) => {
    $('askText').textContent = text;
    $('askBox').classList.remove('hidden');
    const done = (v) => { $('askBox').classList.add('hidden'); $('askYes').onclick = $('askNo').onclick = null; resolve(v); };
    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
  });
}

// ------------------------------------------------------------------ staff menu: hold the RHIC logo 7 s, then PIN
const HOLD_MS = 7000;
let pin = null, staffIdle, holdTimer = null;
const logo = $('brandLogo');
function stopHold() { clearTimeout(holdTimer); holdTimer = null; }
logo.addEventListener('pointerdown', (ev) => {
  ev.preventDefault();
  logo.setPointerCapture?.(ev.pointerId); // keep tracking even if the finger drifts a little
  stopHold();
  holdTimer = setTimeout(() => { holdTimer = null; openPin(); }, HOLD_MS);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) logo.addEventListener(type, stopHold);
logo.addEventListener('contextmenu', (ev) => ev.preventDefault()); // no "save image" menu on a long press
function openPin() {
  $('pinInput').value = ''; $('pinErr').textContent = '';
  $('pinBox').classList.remove('hidden');
  setTimeout(() => $('pinInput').focus(), 50);
}
$('pinCancel').addEventListener('click', () => $('pinBox').classList.add('hidden'));
$('pinForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const p = $('pinInput').value.trim();
  try {
    if (!(await rpc('raffle_check_pin', { p_pin: p }))) { $('pinErr').textContent = 'Wrong PIN.'; return; }
  } catch (e) { $('pinErr').textContent = e.message; return; }
  pin = p;
  $('pinBox').classList.add('hidden');
  openStaff();
});

function openStaff() {
  $('staff').classList.remove('hidden');
  showTab('roles');
  bumpIdle();
}
function closeStaff() {
  $('staff').classList.add('hidden');
  pin = null; clearTimeout(staffIdle);
}
function bumpIdle() { clearTimeout(staffIdle); staffIdle = setTimeout(closeStaff, 3 * 60_000); }
$('staff').addEventListener('pointerdown', bumpIdle);
$('staff').addEventListener('keydown', bumpIdle);
$('staffClose').addEventListener('click', closeStaff);

let tab = 'roles';
function showTab(name) {
  tab = name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('[data-panel]').forEach((s) => { s.hidden = s.dataset.panel !== name; });
  loadTab();
}
$('tabs').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) showTab(b.dataset.tab); });
const staffOpen = () => !$('staff').classList.contains('hidden');
function loadTab() {
  if (!staffOpen()) return;
  ({ roles: loadRoles, prizes: loadPrizes, winners: loadWinners, event: loadEvent, settings: loadSettingsTab })[tab]?.();
}
async function readSettings() {
  const { data, error } = await sb.from('raffle_settings').select('*').eq('id', 1).single();
  if (error) throw new Error(errMsg(error));
  settings = data;
  return data;
}
const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

// ---------- roles
async function loadRoles() {
  try {
    const [{ data: roles, error }, s] = await Promise.all([sb.from('raffle_roles').select('*').order('sort'), readSettings()]);
    if (error) throw error;
    $('syncInfo').textContent = `Attendee list last refreshed: ${when(s.last_sync_at)}${s.last_sync_count != null ? ` · ${s.last_sync_count.toLocaleString()} people` : ''}`;
    $('roleList').innerHTML = roles.length ? roles.map((r) => `
      <div class="role">
        <label class="switch"><input type="checkbox" data-role="${esc(r.role)}" ${r.enabled ? 'checked' : ''}><span></span></label>
        <div class="name">${esc(roleLabel(r.role))}</div>
        <div class="count">${r.attendee_count.toLocaleString()} people</div>
      </div>`).join('') : '<p class="meta">No roles yet. Set the event and sign in to Eventegration, then refresh the attendee list.</p>';
  } catch (e) { $('roleList').innerHTML = `<p class="err">${esc(errMsg(e))}</p>`; }
}
$('roleList').addEventListener('change', async (ev) => {
  const box = ev.target.closest('input[data-role]');
  if (!box) return;
  box.disabled = true;
  try { await rpc('raffle_set_role', { p_pin: pin, p_role: box.dataset.role, p_enabled: box.checked }); }
  catch (e) { box.checked = !box.checked; $('syncMsg').textContent = e.message; }
  finally { box.disabled = false; refresh(); }
});
$('syncBtn').addEventListener('click', async () => {
  const btn = $('syncBtn'); btn.disabled = true; $('syncMsg').textContent = 'Downloading the attendee directory…';
  try {
    const r = await bridge('sync', pin);
    $('syncMsg').textContent = `Done: ${r.count.toLocaleString()} people in ${r.roles.length} role${r.roles.length === 1 ? '' : 's'}.` +
      (r.missingNames ? ` ${r.missingNames} have no published name and will show as role + number.` : '');
  } catch (e) { $('syncMsg').textContent = e.message; }
  finally { btn.disabled = false; loadRoles(); refresh(); }
});

// ---------- prizes
async function loadPrizes() {
  const { data, error } = await sb.from('raffle_prizes').select('*').order('sort');
  if (error) { $('prizeBody').innerHTML = `<tr><td colspan="3" class="err">${esc(errMsg(error))}</td></tr>`; return; }
  $('prizeBody').innerHTML = data.map((p) => `<tr><td>${esc(p.emoji)} ${esc(p.name)} <small>${esc(p.tier)}</small></td><td class="num ${p.remaining ? '' : 'out'}">${p.remaining}</td><td class="num">${p.quantity}</td></tr>`).join('')
    || '<tr><td colspan="3" class="meta">No prizes loaded yet. Press Reset raffle to load prizes.js.</td></tr>';
  const left = data.reduce((s, p) => s + p.remaining, 0), total = data.reduce((s, p) => s + p.quantity, 0);
  $('prizeMeta').textContent = `${left} of ${total} prizes left`;
}
$('resetBtn').addEventListener('click', async () => {
  if (!(await ask('Reset the raffle? All prizes go back to full stock (from prizes.js) and the winners list is cleared. This cannot be undone.'))) return;
  try {
    await rpc('raffle_reset', { p_pin: pin, p_prizes: PRIZES.map(({ name, emoji, tier, color, quantity }) => ({ name, emoji, tier, color, quantity })) });
    say('Raffle reset.', false, 4000);
  } catch (e) { say(e.message, true, 6000); }
  loadPrizes(); refresh();
});

// ---------- winners
let winners = [];
async function loadWinners() {
  const { data, error } = await sb.from('raffle_draws').select('*').order('id', { ascending: false }).limit(1000);
  if (error) { $('winnerBody').innerHTML = `<tr><td colspan="5" class="err">${esc(errMsg(error))}</td></tr>`; return; }
  winners = data;
  $('winnerBody').innerHTML = data.map((d) => `<tr>
      <td>${String(d.draw_no).padStart(4, '0')}</td>
      <td>${new Date(d.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
      <td>${esc(winnerName(d, 'full'))}<br><small>${esc([d.winner_company, roleLabel(d.role), `#${d.attendee_id}`].filter(Boolean).join(' · '))}</small></td>
      <td>${esc(d.prize_emoji)} ${esc(d.prize_name)}</td>
      <td>${d.status === 'absent' ? '<span class="tag">not here</span>' : d.status === 'playing' ? '<span class="tag">on screen</span>' : ''}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="meta">No draws yet.</td></tr>';
}
$('csvBtn').addEventListener('click', async () => {
  await loadWinners();
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Draw no', 'Time', 'Name', 'Company', 'Role', 'Attendee id', 'Prize', 'Tier', 'Status'],
    ...winners.slice().reverse().map((d) => [d.draw_no, new Date(d.created_at).toLocaleString(), d.winner_name, d.winner_company, d.role, d.attendee_id, d.prize_name, d.prize_tier, d.status === 'absent' ? 'not here' : d.status])];
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `raffle-winners-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
});

// ---------- Eventegration
let ee = { email: '', roles: [], role: null };
async function loadEvent() {
  try {
    const s = await readSettings();
    $('eventId').value = s.event_id ?? '';
    const st = await bridge('status', pin);
    showAccount(st);
  } catch (e) { $('accountMsg').textContent = e.message; }
}
function showAccount(st) {
  const a = st.account;
  $('accountMsg').textContent = st.connected
    ? `Signed in as ${a?.name ? `${a.name} (${a.email})` : a?.email ?? 'a staff attendee'}${a?.role ? ` · ${roleLabel(a.role)}` : ''}.`
    : 'Not signed in to Eventegration.';
  $('disconnectBtn').hidden = !st.connected;
  $('signinFlow').hidden = st.connected;
  resetFlow();
}
function resetFlow() {
  $('roleChoice').hidden = $('codeForm').hidden = $('pwForm').hidden = true;
  $('eeErr').textContent = '';
}
$('eventForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('eventMsg').textContent = 'Checking…';
  try {
    await rpc('raffle_set_settings', { p_pin: pin, p: { event_id: $('eventId').value.trim() } });
    const e = await bridge('event', pin);
    $('eventMsg').textContent = `${e.title ?? 'Event found'}${e.startDate ? ` · ${e.startDate} to ${e.endDate}` : ''}. ` +
      (e.attendeeDirectory ? 'Attendee directory: published.' : 'Attendee directory: NOT published yet. Ask the organiser to publish the roles you need.');
  } catch (e) { $('eventMsg').textContent = e.message; }
});
$('emailForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  resetFlow();
  ee = { email: $('eeEmail').value.trim(), roles: [], role: null };
  try {
    const r = await bridge('identify', pin, { email: ee.email });
    if (!r.found) {
      $('eeErr').textContent = r.contactOrganiser ? 'This registration cannot sign in. Contact the organiser.' : 'This email is not registered at this event (staff and crew roles cannot sign in).';
      return;
    }
    ee.roles = r.roles ?? [];
    if (ee.roles.length === 1) chooseRole(ee.roles[0].role, r.codeSent);
    else {
      $('roleChoice').innerHTML = '<span class="note">Sign in as:</span>' + ee.roles.map((x) => `<button type="button" class="ghost" data-role="${esc(x.role)}">${esc(x.label || roleLabel(x.role))}</button>`).join('');
      $('roleChoice').hidden = false;
    }
  } catch (e) { $('eeErr').textContent = e.message; }
});
$('roleChoice').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-role]'); if (b) chooseRole(b.dataset.role, false); });
function chooseRole(role, codeSent) {
  ee.role = role;
  $('roleChoice').hidden = true;
  $('codeForm').hidden = false; $('pwForm').hidden = false;
  $('eeErr').textContent = codeSent ? `A code was emailed to ${ee.email}.` : 'Sign in with a password, or press "Email me a code".';
}
$('sendCode').addEventListener('click', async () => {
  try { await bridge('request', pin, { email: ee.email, role: ee.role }); $('eeErr').textContent = `A code was emailed to ${ee.email}.`; }
  catch (e) { $('eeErr').textContent = e.message; }
});
async function finishSignIn(action, extra) {
  try { showAccount(await bridge(action, pin, { email: ee.email, role: ee.role, ...extra })); $('accountMsg').textContent += ' Now refresh the attendee list under Roles.'; }
  catch (e) { $('eeErr').textContent = e.message; }
}
$('codeForm').addEventListener('submit', (ev) => { ev.preventDefault(); finishSignIn('verify', { code: $('eeCode').value }); });
$('pwForm').addEventListener('submit', (ev) => { ev.preventDefault(); finishSignIn('password', { password: $('eePassword').value }); $('eePassword').value = ''; });
$('disconnectBtn').addEventListener('click', async () => {
  if (!(await ask('Sign out of Eventegration? The attendee list already downloaded is kept.'))) return;
  try { showAccount(await bridge('disconnect', pin)); } catch (e) { $('accountMsg').textContent = e.message; }
});

// ---------- settings
async function loadSettingsTab() {
  try {
    const s = await readSettings();
    $('revealSec').value = s.reveal_seconds; $('nameStyle').value = s.name_style; $('showCompany').checked = s.show_company; $('newPin').value = '';
  } catch (e) { $('settingsMsg').textContent = e.message; }
}
$('settingsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const newPin = $('newPin').value.trim();
  try {
    await rpc('raffle_set_settings', { p_pin: pin, p: { reveal_seconds: Number($('revealSec').value), name_style: $('nameStyle').value, show_company: $('showCompany').checked, ...(newPin ? { new_pin: newPin } : {}) } });
    if (newPin) pin = newPin;
    $('settingsMsg').textContent = 'Saved.'; $('newPin').value = '';
  } catch (e) { $('settingsMsg').textContent = e.message; }
});
$('signOutDevice').addEventListener('click', async () => {
  if (!(await ask('Sign this tablet out? You will need the raffle device account to sign in again.'))) return;
  await sb.auth.signOut(); location.reload();
});

// ------------------------------------------------------------------ boot
await signedIn('tablet');
keepAwake();
const setLink = (s) => { const d = $('linkDot'); d.className = `dot ${s}`; d.title = s; };
setLink('polling');
let debounce;
watch(['raffle_draws', 'raffle_roles', 'raffle_prizes'], (table) => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { refresh(); if (staffOpen() && ((table === 'raffle_roles' && tab === 'roles') || (table === 'raffle_prizes' && tab === 'prizes') || (table === 'raffle_draws' && tab === 'winners'))) loadTab(); }, 150);
}, setLink);
refresh();
setInterval(refresh, 3000);
