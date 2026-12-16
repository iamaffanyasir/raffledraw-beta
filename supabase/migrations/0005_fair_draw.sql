-- ============================================================
--  Raffle draw: provably fair mode
--  Run once in Supabase → SQL Editor, after 0004_draw_limit.sql. Safe to run again.
--  Then deploy the Edge Function supabase/functions/fairdraw (README, step "Provably fair").
-- ============================================================
--
--  How a fair draw works, so that anyone can check it afterwards:
--
--  1. Lock the list. The people who can win (switched-on roles, still registered, not drawn yet)
--     are written down as "role:registration-id" keys, sorted, and fingerprinted with SHA-256.
--     The TV shows the fingerprint. After this the list cannot change without the fingerprint
--     changing. Staff can lock it from the tablet; otherwise the first DRAW locks it.
--
--  2. Wait for a public random number. The fairdraw Edge Function picks the first round of drand
--     (https://drand.love, the "quicknet" beacon, a new number every 3 seconds, run by universities
--     and companies) that comes AFTER the list was locked and after DRAW was pressed. Nobody,
--     including the organiser, can know that number in advance.
--
--  3. Pick by a fixed rule:  people left = locked list minus everyone already drawn from it,
--     in the same sorted order;  n = how many are left;
--     index = SHA-256("<drand randomness>:<draw number>") read as a whole number, modulo n;
--     the winner is person number index (counting from 0).
--
--  Everything needed to redo step 3 is saved: the list, the round, its randomness and signature.
--  The tablet downloads it as an audit file; verify.html redoes every step in any browser.

-- ------------------------------------------------------------------ tables
alter table public.raffle_settings add column if not exists fair_mode boolean not null default true;

create table if not exists public.raffle_seals (
  id         bigint generated always as identity primary key,
  sealed_at  timestamptz not null default now(),
  pool_size  int not null,
  pool_hash  text not null,          -- SHA-256 of the keys joined by newlines, hex
  keys       text[] not null         -- 'role:attendee_id', sorted by byte (collate "C")
);

alter table public.raffle_draws add column if not exists seal_id bigint references public.raffle_seals (id) on delete set null;
alter table public.raffle_draws add column if not exists drand_round bigint;
alter table public.raffle_draws add column if not exists drand_randomness text;
alter table public.raffle_draws add column if not exists drand_signature text;
alter table public.raffle_draws add column if not exists pool_left int;     -- n: people left in the list
alter table public.raffle_draws add column if not exists pick_index int;    -- the index the rule gave

alter table public.raffle_seals enable row level security;
revoke all on public.raffle_seals from anon, authenticated;
grant select on public.raffle_seals to authenticated;
grant all on public.raffle_seals to service_role;
drop policy if exists raffle_read on public.raffle_seals;
create policy raffle_read on public.raffle_seals for select to authenticated using (true);

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'raffle_seals') then
    alter publication supabase_realtime add table public.raffle_seals;
  end if;
end $$;

-- ------------------------------------------------------------------ helpers
-- drand quicknet: round 1 was at genesis, then one round every 3 seconds.
create or replace function public._raffle_drand_time(p_round bigint) returns timestamptz
language sql immutable as $$ select to_timestamp(1692803367 + (p_round - 1) * 3) $$;

-- A hex number (any length) modulo n, digit by digit, so it never overflows.
create or replace function public._raffle_hex_mod(p_hex text, p_n int) returns int
language plpgsql immutable as $$
declare r bigint := 0; i int;
begin
  for i in 1 .. length(p_hex) loop
    r := (r * 16 + (position(substr(lower(p_hex), i, 1) in '0123456789abcdef') - 1)) % p_n;
  end loop;
  return r::int;
end $$;

create or replace function public._raffle_seal_now() returns public.raffle_seals
language sql stable security definer set search_path = public as $$
  select * from raffle_seals order by id desc limit 1;
$$;

-- Write down everyone who can win right now, and fingerprint the list.
create or replace function public._raffle_make_seal() returns public.raffle_seals
language plpgsql security definer set search_path = public as $$
declare v_keys text[]; v_row raffle_seals;
begin
  select coalesce(array_agg(k order by k collate "C"), '{}') into v_keys from (
    select a.role || ':' || a.attendee_id as k
    from raffle_attendees a join raffle_roles r on r.role = a.role and r.enabled
    where a.active
      and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)
  ) t;
  if cardinality(v_keys) = 0 then
    raise exception 'Nobody is left to draw. Switch on more roles or refresh the attendee list.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  delete from raffle_seals where id is not null and not exists (select 1 from raffle_draws d where d.seal_id = raffle_seals.id);
  insert into raffle_seals (pool_size, pool_hash, keys)
  values (cardinality(v_keys), encode(sha256(convert_to(array_to_string(v_keys, E'\n'), 'UTF8')), 'hex'), v_keys)
  returning * into v_row;
  return v_row;
end $$;

-- The locked list minus everyone already drawn from it, in the same order.
create or replace function public._raffle_seal_left(p_seal public.raffle_seals) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(k order by k collate "C"), '{}')
  from unnest(p_seal.keys) k
  where not exists (select 1 from raffle_draws d where d.seal_id = p_seal.id and d.role || ':' || d.attendee_id = k);
$$;

-- Everything a draw (or a redraw) must pass before it may happen. Takes the draw lock.
create or replace function public._raffle_fair_guard(p_redraw_of bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_old raffle_draws; v_max int;
begin
  perform _raffle_guard_screen();
  if not (select fair_mode from raffle_settings where id = 1) then
    raise exception 'Provably fair mode is off (staff menu → Settings).' using errcode = 'P0001', hint = 'fair-off';
  end if;
  if p_redraw_of is null then
    select max_draws into v_max from raffle_settings where id = 1;
    if (select count(*) from raffle_draws where status <> 'absent') >= v_max then
      raise exception 'All % draws are done.', v_max using errcode = 'P0001', hint = 'max-draws';
    end if;
  else
    select * into v_old from raffle_draws where id = p_redraw_of;
    if not found or v_old.status <> 'done' then
      raise exception 'That draw cannot be redrawn.' using errcode = 'P0001', hint = 'bad-draw';
    end if;
    if exists (select 1 from raffle_draws where id > v_old.id and status <> 'absent') then
      raise exception 'Only the latest winner can be redrawn.' using errcode = 'P0001', hint = 'not-latest';
    end if;
  end if;
end $$;

-- ------------------------------------------------------------------ the fair draw (server only)
-- Step 1, called by the fairdraw Edge Function: may we draw? Locks the list if it is not locked.
create or replace function public.raffle_fair_prepare(p_redraw_of bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_seal raffle_seals;
begin
  perform _raffle_fair_guard(p_redraw_of);
  v_seal := _raffle_seal_now();
  if v_seal.id is null then v_seal := _raffle_make_seal(); end if;
  if cardinality(_raffle_seal_left(v_seal)) = 0 then
    raise exception 'Everyone in the locked list has been drawn. Clear winners to start over.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  return jsonb_build_object(
    'seal_id', v_seal.id,
    'sealed_at', extract(epoch from v_seal.sealed_at),
    'now', extract(epoch from clock_timestamp()),
    'last_round', (select max(drand_round) from raffle_draws where seal_id = v_seal.id));
end $$;

-- Step 2, called by the fairdraw Edge Function with the drand round it waited for.
create or replace function public.raffle_fair_draw(p_redraw_of bigint, p_seal_id bigint, p_round bigint,
                                                   p_randomness text, p_signature text) returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare
  v_seal raffle_seals; v_left text[]; v_n int; v_no int; v_idx int; v_key text;
  v_win raffle_attendees; v_row raffle_draws; v_rand text := lower(p_randomness); v_t timestamptz;
begin
  perform _raffle_fair_guard(p_redraw_of);
  v_seal := _raffle_seal_now();
  if v_seal.id is distinct from p_seal_id then
    raise exception 'The list was locked again while drawing. Press DRAW again.' using errcode = 'P0001', hint = 'seal-changed';
  end if;

  -- The random number must be a real, fresh drand quicknet value from after the list was locked.
  if v_rand !~ '^[0-9a-f]{64}$' or lower(p_signature) !~ '^[0-9a-f]{96}$'
     or encode(sha256(decode(lower(p_signature), 'hex')), 'hex') <> v_rand then
    raise exception 'The public random number is not valid.' using errcode = 'P0001', hint = 'bad-beacon';
  end if;
  v_t := _raffle_drand_time(p_round);
  if v_t <= v_seal.sealed_at or v_t > clock_timestamp() + interval '5 seconds' or v_t < clock_timestamp() - interval '60 seconds'
     or p_round <= coalesce((select max(drand_round) from raffle_draws where seal_id = v_seal.id), 0) then
    raise exception 'The public random number is not from the right moment. Press DRAW again.' using errcode = 'P0001', hint = 'bad-round';
  end if;

  v_left := _raffle_seal_left(v_seal);
  v_n := cardinality(v_left);
  if v_n = 0 then
    raise exception 'Everyone in the locked list has been drawn. Clear winners to start over.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  v_no := (select coalesce(max(draw_no), 0) + 1 from raffle_draws);
  v_idx := _raffle_hex_mod(encode(sha256(convert_to(v_rand || ':' || v_no, 'UTF8')), 'hex'), v_n);
  v_key := v_left[v_idx + 1];

  select * into v_win from raffle_attendees a where a.role || ':' || a.attendee_id = v_key limit 1;
  if v_win.role is null then   -- only if the attendee row is gone: keep the key, name unknown
    v_win.role := split_part(v_key, ':', 1);
    v_win.attendee_id := substr(v_key, length(v_win.role) + 2);
  end if;

  if p_redraw_of is not null then update raffle_draws set status = 'absent' where id = p_redraw_of; end if;
  insert into raffle_draws (draw_no, role, attendee_id, winner_name, winner_company, winner_designation, winner_country,
                            redraw_of, seal_id, drand_round, drand_randomness, drand_signature, pool_left, pick_index)
  values (v_no, v_win.role, v_win.attendee_id, v_win.name, v_win.company, v_win.designation, v_win.country,
          p_redraw_of, v_seal.id, p_round, v_rand, lower(p_signature), v_n, v_idx)
  returning * into v_row;
  return v_row;
end $$;

-- ------------------------------------------------------------------ staff: lock and unlock the list
create or replace function public.raffle_seal(p_pin text) returns public.raffle_seals
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  if exists (select 1 from raffle_draws d where d.seal_id = (select id from _raffle_seal_now())) then
    raise exception 'Winners were already drawn from the locked list. Clear winners to start over.' using errcode = 'P0001', hint = 'sealed';
  end if;
  return _raffle_make_seal();
end $$;

create or replace function public.raffle_unseal(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  if exists (select 1 from raffle_draws d where d.seal_id = (select id from _raffle_seal_now())) then
    raise exception 'Winners were already drawn from the locked list. Clear winners to start over.' using errcode = 'P0001', hint = 'sealed';
  end if;
  delete from raffle_seals where id is not null;
end $$;

-- ------------------------------------------------------------------ the plain draw refuses in fair mode
create or replace function public._raffle_refuse_in_fair_mode() returns void
language plpgsql security definer set search_path = public as $$
begin
  if (select fair_mode from raffle_settings where id = 1) then
    raise exception 'Provably fair mode is on, so draws go through the fairdraw function. Reload this page.' using errcode = 'P0001', hint = 'fair-mode';
  end if;
end $$;

create or replace function public.raffle_draw() returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare v_win raffle_attendees; v_row raffle_draws; v_max int;
begin
  perform _raffle_guard_screen();
  perform _raffle_refuse_in_fair_mode();
  select max_draws into v_max from raffle_settings where id = 1;
  if (select count(*) from raffle_draws where status <> 'absent') >= v_max then
    raise exception 'All % draws are done.', v_max using errcode = 'P0001', hint = 'max-draws';
  end if;
  v_win := _raffle_pick_winner();
  insert into raffle_draws (draw_no, role, attendee_id, winner_name, winner_company, winner_designation, winner_country)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_win.role, v_win.attendee_id,
          v_win.name, v_win.company, v_win.designation, v_win.country)
  returning * into v_row;
  return v_row;
end $$;

create or replace function public.raffle_redraw(p_draw_id bigint) returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare v_old raffle_draws; v_win raffle_attendees; v_row raffle_draws;
begin
  perform _raffle_guard_screen();
  perform _raffle_refuse_in_fair_mode();
  select * into v_old from raffle_draws where id = p_draw_id;
  if not found or v_old.status <> 'done' then
    raise exception 'That draw cannot be redrawn.' using errcode = 'P0001', hint = 'bad-draw';
  end if;
  if exists (select 1 from raffle_draws where id > v_old.id and status <> 'absent') then
    raise exception 'Only the latest winner can be redrawn.' using errcode = 'P0001', hint = 'not-latest';
  end if;
  v_win := _raffle_pick_winner();
  update raffle_draws set status = 'absent' where id = v_old.id;
  insert into raffle_draws (draw_no, role, attendee_id, winner_name, winner_company, winner_designation, winner_country, redraw_of)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_win.role, v_win.attendee_id,
          v_win.name, v_win.company, v_win.designation, v_win.country, v_old.id)
  returning * into v_row;
  return v_row;
end $$;

-- ------------------------------------------------------------------ stats, settings, reset
create or replace function public.raffle_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_stale interval := _raffle_stale_after(); v_fair boolean; v_seal raffle_seals;
begin
  select fair_mode into v_fair from raffle_settings where id = 1;
  v_seal := _raffle_seal_now();
  return jsonb_build_object(
    'eligible', case when v_fair and v_seal.id is not null then cardinality(_raffle_seal_left(v_seal))
                else (select count(*) from raffle_attendees a join raffle_roles r on r.role = a.role and r.enabled
                      where a.active and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)) end,
    'attendees', (select count(*) from raffle_attendees where active),
    'winners', (select count(*) from raffle_draws where status <> 'absent'),
    'max_draws', (select max_draws from raffle_settings where id = 1),
    'fair_mode', v_fair,
    'seal', case when v_seal.id is null then null else jsonb_build_object(
              'id', v_seal.id, 'sealed_at', v_seal.sealed_at, 'pool_size', v_seal.pool_size, 'pool_hash', v_seal.pool_hash) end,
    'busy', exists (select 1 from raffle_draws where status = 'playing' and created_at >= now() - v_stale),
    'screen_online', coalesce((select screen_seen_at from raffle_settings where id = 1) >= now() - interval '30 seconds', false),
    'last_draw', (select to_jsonb(d) from raffle_draws d order by id desc limit 1)
  );
end $$;

create or replace function public.raffle_set_settings(p_pin text, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_fair boolean := (p->>'fair_mode')::boolean;
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  if v_fair is not null and v_fair is distinct from (select fair_mode from raffle_settings where id = 1) then
    if exists (select 1 from raffle_draws where status <> 'absent') then
      raise exception 'Clear winners before switching provably fair mode on or off.' using errcode = 'P0001', hint = 'has-winners';
    end if;
    delete from raffle_seals where id is not null;
  end if;
  update raffle_settings set
    event_id       = case when p ? 'event_id' then nullif(trim(p->>'event_id'), '') else event_id end,
    name_style     = coalesce(p->>'name_style', name_style),
    show_company   = coalesce((p->>'show_company')::boolean, show_company),
    reveal_seconds = coalesce((p->>'reveal_seconds')::int, reveal_seconds),
    max_draws      = coalesce((p->>'max_draws')::int, max_draws),
    fair_mode      = coalesce(v_fair, fair_mode),
    updated_at     = now()
  where id = 1;
  if coalesce(length(trim(p->>'new_pin')), 0) > 0 then
    if length(trim(p->>'new_pin')) < 4 then
      raise exception 'The PIN needs at least 4 characters.' using errcode = 'P0001', hint = 'short-pin';
    end if;
    update raffle_secrets set value = trim(p->>'new_pin') where key = 'pin';
  end if;
end $$;

-- Clear winners also unlocks the list, so the next raffle locks a fresh one.
create or replace function public.raffle_reset(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  update raffle_draws set redraw_of = null where redraw_of is not null;
  delete from raffle_draws where id is not null;
  delete from raffle_seals where id is not null;
end $$;

-- ------------------------------------------------------------------ function access
revoke all on function public._raffle_drand_time(bigint), public._raffle_hex_mod(text, int), public._raffle_seal_now(),
                       public._raffle_make_seal(), public._raffle_seal_left(public.raffle_seals), public._raffle_fair_guard(bigint),
                       public._raffle_refuse_in_fair_mode() from public, anon, authenticated;
-- Only the fairdraw Edge Function (service role) may draw in fair mode: it fetches the random number itself.
revoke all on function public.raffle_fair_prepare(bigint), public.raffle_fair_draw(bigint, bigint, bigint, text, text)
  from public, anon, authenticated;
grant execute on function public.raffle_fair_prepare(bigint), public.raffle_fair_draw(bigint, bigint, bigint, text, text) to service_role;
revoke all on function public.raffle_seal(text), public.raffle_unseal(text), public.raffle_draw(), public.raffle_redraw(bigint),
                       public.raffle_stats(), public.raffle_set_settings(text, jsonb), public.raffle_reset(text) from public, anon;
grant execute on function public.raffle_seal(text), public.raffle_unseal(text), public.raffle_draw(), public.raffle_redraw(bigint),
                          public.raffle_stats(), public.raffle_set_settings(text, jsonb), public.raffle_reset(text) to authenticated;
