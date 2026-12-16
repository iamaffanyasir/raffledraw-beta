// Staff tablet: starts draws on the TV, redraws absent winners, and (behind the PIN)
// manages roles, winners, the Eventegration sign-in and display settings.
import { EVENT } from './event.js';
import { sb, rpc, bridge, fairDraw, watch, signedIn, winnerName, roleLabel, roleColor, esc, errMsg, keepAwake } from './backend.js';
import { drawBadge } from './badge.js';
import { DRAND, shortPrint } from './fair.js';

const $ = (id) => document.getElementById(id);
const SPIN = '<span class="spinner"></span>';
// Shows a spinner on the button (or a form's submit button) while fn runs, and blocks double taps.
async function busy(el, fn) {
  const btn = el?.tagName === 'FORM' ? el.querySelector('button:not([type=button])') : el;
  if (btn?.classList.contains('loading')) return;
  btn?.classList.add('loading'); if (btn) btn.disabled = true;
  try { return await fn(); }
  finally { btn?.classList.remove('loading'); if (btn) btn.disabled = false; }
}
// Puts a spinner and text in a note line.
const working = (id, text) => { $(id).innerHTML = `${SPIN}${esc(text)}`; };
$('eventSub').textContent = EVENT.eyebrow;
$('eventTitle').textContent = EVENT.title + ' ';
$('eventTitle').append(Object.assign(document.createElement('em'), { textContent: EVENT.titleAccent }));
document.title = `${EVENT.title} ${EVENT.titleAccent} · Control`;

let stats = null, settings = null, drawing = false, fetching = false, message = { text: 'Connecting…', err: false }, msgTimer;

// ------------------------------------------------------------------ main screen
function say(text, err = false, ms = 0) {
  message = { text, err };
  clearTimeout(msgTimer);
  if (ms) msgTimer = setTimeout(() => { message = { text: '', err: false }; render(); }, ms);
  render();
}

function render() {
  const btn = $('drawBtn'), label = $('drawLabel');
  const allDone = stats && stats.max_draws != null
    ? `All ${stats.max_draws} draw${stats.max_draws === 1 ? ' is' : 's are'} done. Thank you!` : '';
  let block = '';
  if (!stats) block = 'Connecting…';
  else if (stats.busy || drawing) block = 'busy';
  else if (allDone && stats.winners >= stats.max_draws) block = allDone;
  else if (!stats.screen_online) block = 'The TV screen is not connected.';
  else if (!stats.eligible) block = stats.attendees ? 'Nobody left to draw. Switch on more roles in the staff menu.' : 'No attendees yet. Open the staff menu → Roles → Refresh attendee list.';

  btn.disabled = !!block;
  btn.classList.toggle('busy', block === 'busy');
  label.textContent = block === 'busy' ? 'DRAWING…' : 'DRAW';

  const m = $('message');
  if (block === 'busy') { m.innerHTML = fetching ? `${SPIN}Waiting for the public random number…` : 'Look at the screen!'; m.className = 'message'; }
  else if (!stats && !message.err) { m.innerHTML = `${SPIN}Connecting…`; m.className = 'message'; }
  else if (message.text) { m.textContent = message.text; m.className = `message${message.err ? ' err' : ''}`; }
  else { m.textContent = block || 'Ready. Press DRAW.'; m.className = `message${block === allDone ? ' done' : block ? ' err' : ''}`; }

  $('screenText').textContent = !stats ? 'Connecting…' : stats.screen_online ? 'TV connected' : 'TV not connected';
  $('screenPill').className = `pill ${!stats ? '' : stats.screen_online ? 'ok' : 'bad'}`;
  $('fairLine').textContent = !stats?.fair_mode ? '' : stats.seal
    ? `Provably fair · list locked: ${stats.seal.pool_size.toLocaleString()} people · fingerprint ${shortPrint(stats.seal.pool_hash)}`
    : 'Provably fair · the list of people locks at the first DRAW';

}

let refreshing = false, again = false;
async function refresh() {
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    stats = await rpc('raffle_stats');
    if (message.text === 'Connecting…') message = { text: '', err: false };
    await loadWall();
  } catch (e) {
    if (!stats) message = { text: errMsg(e), err: true };
  } finally {
    refreshing = false;
    render();
    if (again) { again = false; refresh(); }
  }
}

// ------------------------------------------------------------------ winners under the heading, and the badge
// Only winners whose reveal is over (status done) are listed, the same as on the TV.
let wallKey = '';
async function loadWall() {
  const { data, error } = await sb.from('raffle_draws').select('*').eq('status', 'done').order('draw_no');
  if (error) return;
  const key = data.map((d) => d.id).join(',');
  if (key === wallKey) return;
  wallKey = key;
  const st = settings ?? { name_style: 'full', show_company: true };
  $('winners').innerHTML = data.map((d, i) => `<div class="w"><span>Winner ${i + 1}</span><b>${esc(winnerName(d, st.name_style))}</b>${
    st.show_company && d.winner_company ? `<i>${esc(d.winner_company)}</i>` : ''}</div>`).join('');
  // a draw whose badge is still waiting is shown as soon as the TV is done with it
  const ready = data.find((d) => d.id === pendingBadge?.id);
  if (ready) showBadge(ready);
}

// The TV's animation takes about 11 s before the badge unfolds; the tablet shows the same badge
// then, so it does not give the result away early. If the TV finishes first, it is shown at once.
const REVEAL_AFTER_MS = 11000;
let pendingBadge = null, badgeTimer;
function waitBadge(d) {
  pendingBadge = d; clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => showBadge(d), REVEAL_AFTER_MS);
}
async function showBadge(d) {
  if (pendingBadge?.id !== d.id) return;
  pendingBadge = null; clearTimeout(badgeTimer);
  const st = await readSettings().catch(() => settings ?? { name_style: 'full', show_company: true });
  await Promise.all(['800 60px Archivo', '600 30px Archivo', '400 40px Inter', '600 40px Inter'].map((f) => document.fonts.load(f).catch(() => {})));
  drawBadge($('badgeCanvas'), d, st);
  const c = $('badgeCanvas'); c.style.animation = 'none'; void c.offsetWidth; c.style.animation = '';
  $('badgeBox').classList.remove('hidden');
}
$('badgeClose').addEventListener('click', () => $('badgeBox').classList.add('hidden'));
$('badgeBox').addEventListener('click', (ev) => { if (ev.target === $('badgeBox')) $('badgeBox').classList.add('hidden'); });

// In provably fair mode the fairdraw Edge Function draws: it waits about 3 seconds for the next public
// random number (drand) before the TV starts. Otherwise the database draws at once.
async function newDraw(redrawOf) {
  if (!stats?.fair_mode) return redrawOf ? rpc('raffle_redraw', { p_draw_id: redrawOf }) : rpc('raffle_draw');
  fetching = true; render();
  try { return await fairDraw(redrawOf ? 'redraw' : 'draw', redrawOf ? { draw_id: redrawOf } : {}); }
  finally { fetching = false; render(); }
}

$('drawBtn').addEventListener('click', async () => {
  if (drawing) return;
  drawing = true; say('');
  try {
    waitBadge(await newDraw());
  } catch (e) {
    say(e.message, true, 6000);
  } finally {
    drawing = false; fetching = false;
    await refresh();
  }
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
  $('pinErr').textContent = '';
  const ok = await busy(ev.currentTarget, async () => {
    try { return await rpc('raffle_check_pin', { p_pin: p }); }
    catch (e) { $('pinErr').textContent = e.message; return null; }
  });
  if (ok === false) $('pinErr').textContent = 'Wrong PIN.';
  if (!ok) return;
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
  ({ roles: loadRoles, winners: loadWinners, event: loadEvent, settings: loadSettingsTab })[tab]?.();
}
async function readSettings() {
  const { data, error } = await sb.from('raffle_settings').select('*').eq('id', 1).single();
  if (error) throw new Error(errMsg(error));
  settings = data;
  return data;
}
const when = (t) => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

// ---------- roles
const PRESENCE_LABEL = { all: 'everyone registered', scanned_or_printed: 'badge printed or scanned', scanned: 'scanned at a gate',
  printed: 'badge printed only', scanned_and_printed: 'badge printed and scanned' };
let apiRoles = null;   // from the last API download: [{ role, kind, presence, count }]
let workshopsOn = true;  // include the 17 December workshops (Edge Function setting)
async function loadRoles() {
  if (!$('roleList').children.length) $('roleList').innerHTML = `<div class="loading-line">${SPIN}Loading roles…</div>`;
  bridge('status', pin).then((st) => {
    const was = JSON.stringify([apiRoles, workshopsOn]);
    apiRoles = st.apiKey ? st.apiRoles : null; workshopsOn = st.workshops !== false;
    if (JSON.stringify([apiRoles, workshopsOn]) !== was && tab === 'roles') loadRoles();
  }).catch(() => {});
  try {
    const [{ data: roles, error }, s] = await Promise.all([sb.from('raffle_roles').select('*').order('sort'), readSettings()]);
    if (error) throw error;
    $('syncInfo').textContent = `Attendee list last refreshed: ${when(s.last_sync_at)}${s.last_sync_count != null ? ` · ${s.last_sync_count.toLocaleString()} people` : ''}`;
    const pres = (role) => { const r = apiRoles?.find((x) => x.role === role); return r ? `<span class="presence">${esc(PRESENCE_LABEL[r.presence] ?? r.presence)}${r.kind === 'role' || !r.kind ? ', payment confirmed' : ''}</span>` : ''; };
    const row = (r) => `
      <div class="role">
        <label class="switch"><input type="checkbox" data-role="${esc(r.role)}" ${r.enabled ? 'checked' : ''}><span></span></label>
        <div class="name">${esc(r.label || roleLabel(r.role))}${r.kind === 'workshop' ? `<span class="presence">payment confirmed, no badge needed · ${esc(r.role)}</span>` : pres(r.role)}</div>
        <div class="count">${r.attendee_count.toLocaleString()} people</div>
      </div>`;
    const conf = roles.filter((r) => r.kind !== 'workshop'), ws = roles.filter((r) => r.kind === 'workshop' && (workshopsOn || r.attendee_count));
    $('roleList').innerHTML = (conf.length ? `<h3 class="list-head">Conference roles <small>badge printed</small></h3>${conf.map(row).join('')}`
      : '<p class="meta">No roles yet. Set the event and sign in to Eventegration, then refresh the attendee list.</p>') +
      `<h3 class="list-head">17 December workshops <small>no badge needed</small></h3>
      <label class="role master"><span class="switch"><input type="checkbox" id="wsMaster" ${workshopsOn ? 'checked' : ''}><span></span></span>
        <span class="name">Include workshop attendees<span class="presence">Everyone with a confirmed 17 December workshop registration is in the draw, even without a printed badge. Press Refresh attendee list after changing this.</span></span></label>` +
      (workshopsOn ? (ws.map(row).join('') || '<p class="meta">No workshops yet: press Refresh attendee list.</p>') : '') +
      '<p class="meta">Someone in more than one list (for example a physician who also took a workshop) has one entry in the draw. They are recognised by their email, which is turned into a code and never stored.</p>';
  } catch (e) { $('roleList').innerHTML = `<p class="err">${esc(errMsg(e))}</p>`; }
}
$('roleList').addEventListener('change', async (ev) => {
  if (ev.target.id === 'wsMaster') {
    const box = ev.target; box.disabled = true; working('syncMsg', 'Saving…');
    try { const st = await bridge('workshops', pin, { on: box.checked }); workshopsOn = st.workshops !== false; $('syncMsg').textContent = 'Saved. Now press Refresh attendee list.'; }
    catch (e) { box.checked = !box.checked; $('syncMsg').textContent = e.message; }
    finally { box.disabled = false; loadRoles(); }
    return;
  }
  const box = ev.target.closest('input[data-role]');
  if (!box) return;
  box.disabled = true; working('syncMsg', 'Saving…');
  try { await rpc('raffle_set_role', { p_pin: pin, p_role: box.dataset.role, p_enabled: box.checked }); $('syncMsg').textContent = ''; }
  catch (e) { box.checked = !box.checked; $('syncMsg').textContent = e.message; }
  finally { box.disabled = false; refresh(); }
});
$('syncBtn').addEventListener('click', async () => {
  const btn = $('syncBtn');
  if (btn.classList.contains('loading')) return;
  btn.classList.add('loading'); btn.disabled = true; working('syncMsg', 'Downloading the attendee directory…');
  try {
    const r = await bridge('sync', pin);
    if (r.source === 'api') { apiRoles = r.summary; workshopsOn = r.workshops !== false; }
    const nRoles = r.roles.filter((x) => x.kind !== 'workshop').length, nWs = r.roles.length - nRoles;
    $('syncMsg').textContent = `Done: ${(r.persons ?? r.count).toLocaleString()} people in ${nRoles} role${nRoles === 1 ? '' : 's'}` +
      (nWs ? ` and ${nWs} workshop${nWs === 1 ? '' : 's'}` : '') +
      (r.source === 'api' ? ` (roles: ${PRESENCE_LABEL[r.presence] ?? r.presence}, payment confirmed).` : '.') +
      (r.persons != null && r.persons < r.count ? ` ${(r.count - r.persons).toLocaleString()} appear in more than one list and count once.` : '') +
      (r.skipped?.length ? ` Skipped, no access: ${r.skipped.map(roleLabel).join(', ')}.` : '') +
      (r.missingNames ? ` ${r.missingNames} have no name and will show as role + number.` : '');
  } catch (e) { $('syncMsg').textContent = e.message; }
  finally { btn.classList.remove('loading'); btn.disabled = false; loadRoles(); refresh(); }
});

$('clearPeopleBtn').addEventListener('click', async () => {
  if (!(await ask('Delete all attendee data (names, companies, the list of who can win)? Do this after the event, as the organiser asks. The winners list is kept. Refresh attendee list brings the data back.'))) return;
  working('syncMsg', 'Deleting attendee data…');
  await busy($('clearPeopleBtn'), async () => {
    try { await rpc('raffle_clear_attendees', { p_pin: pin }); $('syncMsg').textContent = 'Attendee data deleted.'; }
    catch (e) { $('syncMsg').textContent = /raffle_clear_attendees|schema cache/i.test(e.message) ? 'The database needs an update: run supabase/migrations/0006_workshops.sql in the Supabase SQL editor.' : e.message; }
    loadRoles(); refresh();
  });
});

// ---------- winners
let winners = [];
async function loadWinners() {
  if (!$('winnerBody').children.length) $('winnerBody').innerHTML = `<tr><td colspan="5"><div class="loading-line">${SPIN}Loading winners…</div></td></tr>`;
  const { data, error } = await sb.from('raffle_draws').select('*').order('id', { ascending: false }).limit(1000);
  if (error) { $('winnerBody').innerHTML = `<tr><td colspan="5" class="err">${esc(errMsg(error))}</td></tr>`; return; }
  winners = data;
  showSeal();
  const latest = data.find((d) => d.status !== 'absent');
  $('winnerBody').innerHTML = data.map((d) => `<tr>
      <td>${String(d.draw_no).padStart(4, '0')}</td>
      <td>${new Date(d.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
      <td>${esc(winnerName(d, 'full'))}<br><small>${esc([d.winner_designation, d.winner_company, d.winner_country].filter(Boolean).join(' · '))}</small></td>
      <td>${esc(roleLabel(d.role))}<br><small>#${esc(d.attendee_id)}</small></td>
      <td>${d.status === 'absent' ? '<span class="tag">not here</span>' : d.status === 'playing' ? '<span class="tag live">on screen</span>'
        : d === latest && d === data[0] ? `<button class="ghost small" data-redraw="${d.id}">Redraw</button>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="5" class="meta">No draws yet.</td></tr>';
}
// The latest winner is not here: mark them absent and draw someone else on the TV.
$('winnerBody').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-redraw]');
  if (!b) return;
  const d = winners.find((w) => String(w.id) === b.dataset.redraw);
  if (!d || !(await ask(`Mark ${winnerName(d, 'full')} as not here and draw someone else on the TV?`))) return;
  working('winnersMsg', 'Drawing again…');
  await busy(b, async () => {
    try { waitBadge(await newDraw(d.id)); $('winnersMsg').textContent = 'A new winner is on the TV.'; }
    catch (e) { $('winnersMsg').textContent = e.message; }
    await loadWinners(); refresh();
  });
});
// ---------- provably fair: the locked list and the audit file
async function latestSeal(withKeys = false) {
  const { data, error } = await sb.from('raffle_seals').select(withKeys ? '*' : 'id, sealed_at, pool_size, pool_hash').order('id', { ascending: false }).limit(1);
  if (error) throw error;
  return data[0] ?? null;
}
async function showSeal() {
  if (!stats?.fair_mode) {
    $('sealInfo').textContent = 'Provably fair mode is off (Settings). Draws are random, but cannot be checked by others afterwards.';
    $('sealBtn').hidden = $('unsealBtn').hidden = $('auditBtn').hidden = true; return;
  }
  $('sealBtn').hidden = $('auditBtn').hidden = false;
  const s = await latestSeal().catch(() => null);
  const used = s && winners.some((d) => d.seal_id === s.id);
  $('sealInfo').innerHTML = s
    ? `List locked at ${esc(new Date(s.sealed_at).toLocaleString())}: <b>${s.pool_size.toLocaleString()} people</b>, fingerprint <b class="print">${esc(shortPrint(s.pool_hash))}</b>. Role switches and attendee refreshes no longer change who can win, until Clear winners.`
    : 'The list is not locked yet. It locks by itself at the first DRAW, or press Lock the list now, so a witness can note the fingerprint before the first draw.';
  $('sealBtn').textContent = s ? 'Lock again' : 'Lock the list now';
  $('sealBtn').hidden = !!used; $('unsealBtn').hidden = !s || !!used;
}
$('sealBtn').addEventListener('click', () => busy($('sealBtn'), async () => {
  try { await rpc('raffle_seal', { p_pin: pin }); $('sealMsg').textContent = 'Locked. The TV shows the fingerprint.'; }
  catch (e) { $('sealMsg').textContent = /function .*raffle_seal|schema cache/i.test(e.message) ? 'The database needs an update: run supabase/migrations/0005_fair_draw.sql in the Supabase SQL editor.' : e.message; }
  await refresh(); await loadWinners();
}));
$('unsealBtn').addEventListener('click', () => busy($('unsealBtn'), async () => {
  try { await rpc('raffle_unseal', { p_pin: pin }); $('sealMsg').textContent = 'Unlocked. The list locks again at the first DRAW.'; }
  catch (e) { $('sealMsg').textContent = e.message; }
  await refresh(); await loadWinners();
}));
// Everything needed to redo the draw: the locked list, and each draw's public random number.
async function buildAudit() {
  const seal = await latestSeal(true);
  if (!seal) throw new Error('The list is not locked yet, so there is nothing to check.');
  const { data: draws, error } = await sb.from('raffle_draws').select('*').eq('seal_id', seal.id).order('draw_no');
  if (error) throw error;
  const no = new Map(draws.map((d) => [d.id, d.draw_no]));
  return {
    format: 'rhic-raffle-audit/1',
    event: `${EVENT.title} ${EVENT.titleAccent}`,
    generated_at: new Date().toISOString(),
    rule: 'People left = the locked list minus everyone already drawn from it, in byte order. n = how many are left. ' +
      'index = SHA-256("<drand randomness>:<draw number>") as a whole number, modulo n. The winner is person number index, counting from 0.',
    check_with: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}verify.html`,
    drand: { beacon: 'quicknet', chain: DRAND.chain, genesis_time: DRAND.genesis, period: DRAND.period, relay: DRAND.relays[0] },
    seal: { id: seal.id, sealed_at: seal.sealed_at, pool_size: seal.pool_size, pool_hash: seal.pool_hash, keys: seal.keys },
    draws: draws.map((d) => ({
      draw_no: d.draw_no, key: `${d.role}:${d.attendee_id}`, winner: d.winner_name, company: d.winner_company,
      status: d.status === 'absent' ? 'not here' : d.status, redraw_of_draw_no: d.redraw_of ? no.get(d.redraw_of) ?? null : null,
      drawn_at: d.created_at, drand_round: d.drand_round, randomness: d.drand_randomness, signature: d.drand_signature,
      pool_left: d.pool_left, pick_index: d.pick_index,
    })),
  };
}
$('auditBtn').addEventListener('click', () => busy($('auditBtn'), async () => {
  try {
    const audit = await buildAudit();
    const blob = new Blob([JSON.stringify(audit, null, 1)], { type: 'application/json' });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `rhic-raffle-audit-${stamp}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    $('sealMsg').textContent = `Audit file downloaded (${audit.draws.length} draw${audit.draws.length === 1 ? '' : 's'}). Open verify.html to check it, or share it.`;
  } catch (e) { $('sealMsg').textContent = errMsg(e); }
}));

$('csvBtn').addEventListener('click', () => busy($('csvBtn'), async () => {
  await loadWinners();
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Draw no', 'Time', 'Name', 'Designation', 'Company', 'Country', 'Role', 'Attendee id', 'Status', 'drand round'],
    ...winners.slice().reverse().map((d) => [d.draw_no, new Date(d.created_at).toLocaleString(), d.winner_name, d.winner_designation, d.winner_company, d.winner_country, d.role, d.attendee_id, d.status === 'absent' ? 'not here' : d.status, d.drand_round ?? ''])];
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `raffle-winners-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
}));

$('resetBtn').addEventListener('click', async () => {
  if (!(await ask('Clear the winners list? Everyone can then be drawn again, and the locked list is unlocked. Download the audit file and the CSV first if you need them: this cannot be undone.'))) return;
  working('winnersMsg', 'Clearing winners…');
  await busy($('resetBtn'), async () => {
    try { await rpc('raffle_reset', { p_pin: pin }); $('winnersMsg').textContent = 'Winners cleared. Everyone can be drawn again.'; }
    catch (e) {
      $('winnersMsg').textContent = /where clause/i.test(e.message)
        ? 'The database needs an update: run supabase/migrations/0003_reset_fix.sql in the Supabase SQL editor, then try again.'
        : e.message;
    }
    await loadWinners(); refresh();
  });
});

// ---------- Eventegration
let ee = { email: '', roles: [], role: null };
async function loadEvent() {
  try {
    const s = await readSettings();
    $('eventId').value = s.event_id ?? '';
    working('accountMsg', 'Checking the Eventegration sign-in…'); working('keyMsg', 'Checking…');
    const st = await bridge('status', pin);
    showAccount(st); showKey(st);
  } catch (e) { $('accountMsg').textContent = e.message; }
}
function showKey(st) {
  $('keyMsg').textContent = st.apiKey
    ? (st.apiKey.from === 'server' ? `API key set on the server (ends in …${st.apiKey.ends}). Attendees are downloaded with it; nothing to paste here.` : `API key saved from this tablet (ends in …${st.apiKey.ends}). Attendees are downloaded with it.`)
    : 'No API key saved yet. Until there is one, the older attendee sign-in below is used.';
  $('keyRemove').hidden = st.apiKey?.from !== 'tablet';
  $('presence').value = st.presence || 'printed';
  $('presenceMsg').textContent = '';
}
$('keyForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const key = $('apiKey').value.trim();
  if (!key) { $('keyMsg').textContent = 'Paste the API key first.'; return; }
  working('keyMsg', 'Checking the key with Eventegration…');
  await busy(ev.currentTarget, async () => {
    try {
      const st = await bridge('apikey', pin, { key });
      $('apiKey').value = ''; showKey(st);
      const roles = st.checked ?? [];
      $('keyMsg').textContent += roles.length
        ? ` It can read: ${roles.map((r) => `${roleLabel(r.role)} (${PRESENCE_LABEL[r.presence] ?? r.presence})`).join(', ')}. Now press Refresh attendee list under Roles.`
        : ' It gives access to no role yet: ask the organiser to add the roles.';
    } catch (e) { $('keyMsg').textContent = e.message; }
  });
});
$('keyRemove').addEventListener('click', async () => {
  if (!(await ask('Remove the Attendees API key? Refreshing the attendee list will then use the older attendee sign-in.'))) return;
  await busy($('keyRemove'), async () => { try { showKey(await bridge('apikey', pin, { key: '' })); } catch (e) { $('keyMsg').textContent = e.message; } });
});
$('presenceForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  working('presenceMsg', 'Saving…');
  await busy(ev.currentTarget, async () => {
    try { showKey(await bridge('presence', pin, { presence: $('presence').value })); $('presenceMsg').textContent = 'Saved. Press Refresh attendee list under Roles to apply it.'; }
    catch (e) { $('presenceMsg').textContent = e.message; }
  });
});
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
  working('eventMsg', 'Checking…');
  await busy(ev.currentTarget, async () => { try {
    await rpc('raffle_set_settings', { p_pin: pin, p: { event_id: $('eventId').value.trim() } });
    const e = await bridge('event', pin);
    $('eventMsg').textContent = `${e.title ?? 'Event found'}${e.startDate ? ` · ${e.startDate} to ${e.endDate}` : ''}. ` +
      (e.attendeeDirectory ? 'Attendee directory: published.' : 'Attendee directory: NOT published yet. Ask the organiser to publish the roles you need.');
  } catch (e) { $('eventMsg').textContent = e.message; } });
});
$('emailForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  resetFlow();
  ee = { email: $('eeEmail').value.trim(), roles: [], role: null };
  await busy(ev.currentTarget, async () => { try {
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
  } catch (e) { $('eeErr').textContent = e.message; } });
});
$('roleChoice').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-role]'); if (b) chooseRole(b.dataset.role, false); });
function chooseRole(role, codeSent) {
  ee.role = role;
  $('roleChoice').hidden = true;
  $('codeForm').hidden = false; $('pwForm').hidden = false;
  $('eeErr').textContent = codeSent ? `A code was emailed to ${ee.email}.` : 'Sign in with a password, or press "Email me a code".';
}
$('sendCode').addEventListener('click', () => busy($('sendCode'), async () => {
  try { await bridge('request', pin, { email: ee.email, role: ee.role }); $('eeErr').textContent = `A code was emailed to ${ee.email}.`; }
  catch (e) { $('eeErr').textContent = e.message; }
}));
async function finishSignIn(form, action, extra) {
  return busy(form, async () => { try { showAccount(await bridge(action, pin, { email: ee.email, role: ee.role, ...extra })); $('accountMsg').textContent += ' Now refresh the attendee list under Roles.'; }
  catch (e) { $('eeErr').textContent = e.message; } });
}
$('codeForm').addEventListener('submit', (ev) => { ev.preventDefault(); finishSignIn(ev.currentTarget, 'verify', { code: $('eeCode').value }); });
$('pwForm').addEventListener('submit', (ev) => { ev.preventDefault(); const pw = $('eePassword').value; $('eePassword').value = ''; finishSignIn(ev.currentTarget, 'password', { password: pw }); });
$('disconnectBtn').addEventListener('click', async () => {
  if (!(await ask('Sign out of Eventegration? The attendee list already downloaded is kept.'))) return;
  await busy($('disconnectBtn'), async () => { try { showAccount(await bridge('disconnect', pin)); } catch (e) { $('accountMsg').textContent = e.message; } });
});

// ---------- settings
async function loadSettingsTab() {
  try {
    const s = await readSettings();
    $('maxDraws').value = s.max_draws ?? 2; $('revealSec').value = s.reveal_seconds; $('nameStyle').value = s.name_style; $('showCompany').checked = s.show_company; $('fairMode').checked = s.fair_mode ?? false; $('newPin').value = '';
  } catch (e) { $('settingsMsg').textContent = e.message; }
}
$('settingsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const newPin = $('newPin').value.trim();
  await busy(ev.currentTarget, async () => { try {
    await rpc('raffle_set_settings', { p_pin: pin, p: { max_draws: Number($('maxDraws').value) || 2, reveal_seconds: Number($('revealSec').value), name_style: $('nameStyle').value, show_company: $('showCompany').checked, fair_mode: $('fairMode').checked, ...(newPin ? { new_pin: newPin } : {}) } });
    if (newPin) pin = newPin;
    $('settingsMsg').textContent = 'Saved.'; $('newPin').value = ''; refresh();
  } catch (e) { $('settingsMsg').textContent = e.message; } });
});
$('signOutDevice').addEventListener('click', async () => {
  if (!(await ask('Sign this tablet out? You will need the raffle device account to sign in again.'))) return;
  await busy($('signOutDevice'), async () => { await sb.auth.signOut(); location.reload(); });
});

// ------------------------------------------------------------------ boot
await signedIn('tablet');
keepAwake();
const setLink = (s) => { const d = $('linkDot'); d.className = `dot ${s}`; d.title = s; };
setLink('polling');
let debounce;
watch(['raffle_draws', 'raffle_roles', 'raffle_seals'], (table) => {
  clearTimeout(debounce);
  debounce = setTimeout(() => { refresh(); if (staffOpen() && ((table === 'raffle_roles' && tab === 'roles') || (table === 'raffle_draws' && tab === 'winners'))) loadTab(); }, 150);
}, setLink);
await readSettings().catch(() => {});   // name style and company, for the winners under the heading
refresh();
setInterval(refresh, 3000);
