-- ============================================================
--  Raffle draw: 17 December workshops, and one entry per person
--  Run once in Supabase → SQL Editor, after 0005_fair_draw.sql. Safe to run again.
--  Then redeploy the Edge Function eventegration (it fills the new columns).
-- ============================================================
--
--  Following the organiser's "Raffle Draw API — Developer Guide" (v1.0, 16 Dec 2026):
--  - Workshop attendees (17 December) are in the draw with a confirmed workshop registration,
--    without a printed badge. Each workshop is a list next to the roles (raffle_roles.kind =
--    'workshop'), with its own switch on the tablet.
--  - One person, one entry. A person can be in a role and in a workshop, or in two roles.
--    raffle_attendees.person_key is a one-way code of their email (made by the Edge Function;
--    the email is never stored). Rows with the same code count once: the conference role is
--    kept over a workshop, then the list order. Someone drawn once is never drawn again under
--    another list. Rows without an email count as their own person.
--  - Delete attendee data after the event: raffle_clear_attendees.

-- ------------------------------------------------------------------ columns
alter table public.raffle_roles add column if not exists kind text not null default 'role';
alter table public.raffle_roles add column if not exists label text;
do $$ begin
  alter table public.raffle_roles add constraint raffle_roles_kind check (kind in ('role', 'workshop'));
exception when duplicate_object then null; end $$;

alter table public.raffle_attendees add column if not exists person_key text;
create index if not exists raffle_attendees_person on public.raffle_attendees (person_key);
alter table public.raffle_draws add column if not exists person_key text;
create index if not exists raffle_draws_person on public.raffle_draws (person_key);

-- A draw remembers who the person is, so they are left out under every other list too.
create or replace function public._raffle_draw_person() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.person_key is null then
    select person_key into new.person_key from raffle_attendees where role = new.role and attendee_id = new.attendee_id;
  end if;
  return new;
end $$;
drop trigger if exists raffle_draw_person on public.raffle_draws;
create trigger raffle_draw_person before insert on public.raffle_draws for each row execute function public._raffle_draw_person();

-- ------------------------------------------------------------------ who can win now
-- Everyone who can win, one row per person: still in the list, in a switched-on role or workshop,
-- and never drawn (under any list).
create or replace function public._raffle_eligible() returns setof public.raffle_attendees
language sql stable security definer set search_path = public as $$
  select distinct on (coalesce(a.person_key, a.role || ':' || a.attendee_id)) a.*
  from raffle_attendees a
  join raffle_roles r on r.role = a.role and r.enabled
  where a.active
    and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)
    and (a.person_key is null or not exists (select 1 from raffle_draws d where d.person_key = a.person_key))
  order by coalesce(a.person_key, a.role || ':' || a.attendee_id),
           (r.kind = 'workshop'), r.sort, a.role collate "C", a.attendee_id collate "C";
$$;

-- Plain mode (provably fair off): a random person from that list.
create or replace function public._raffle_pick_winner() returns public.raffle_attendees
language plpgsql security definer set search_path = public as $$
declare v raffle_attendees;
begin
  select * into v from _raffle_eligible() order by random() limit 1;
  if not found then
    raise exception 'Nobody is left to draw. Switch on more roles or refresh the attendee list.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  return v;
end $$;

-- Provably fair mode: the locked list is that list, one key per person.
create or replace function public._raffle_make_seal() returns public.raffle_seals
language plpgsql security definer set search_path = public as $$
declare v_keys text[]; v_row raffle_seals;
begin
  select coalesce(array_agg(k order by k collate "C"), '{}') into v_keys
  from (select e.role || ':' || e.attendee_id as k from _raffle_eligible() e) t;
  if cardinality(v_keys) = 0 then
    raise exception 'Nobody is left to draw. Switch on more roles or refresh the attendee list.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  delete from raffle_seals where id is not null and not exists (select 1 from raffle_draws d where d.seal_id = raffle_seals.id);
  insert into raffle_seals (pool_size, pool_hash, keys)
  values (cardinality(v_keys), encode(sha256(convert_to(array_to_string(v_keys, E'\n'), 'UTF8')), 'hex'), v_keys)
  returning * into v_row;
  return v_row;
end $$;

create or replace function public.raffle_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_stale interval := _raffle_stale_after(); v_fair boolean; v_seal raffle_seals;
begin
  select fair_mode into v_fair from raffle_settings where id = 1;
  v_seal := _raffle_seal_now();
  return jsonb_build_object(
    'eligible', case when v_fair and v_seal.id is not null then cardinality(_raffle_seal_left(v_seal))
                else (select count(*) from _raffle_eligible()) end,
    'attendees', (select count(distinct coalesce(person_key, role || ':' || attendee_id)) from raffle_attendees where active),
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

-- ------------------------------------------------------------------ delete attendee data after the event
-- The guide: delete the data when the draw and any follow-up are done. Removes every attendee
-- (names, companies, person codes) and an unused locked list. The winners list is kept, with
-- the winners' names, and a locked list that winners were drawn from (registration numbers only),
-- so the draw can still be checked; Clear winners removes those too.
create or replace function public.raffle_clear_attendees(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  if exists (select 1 from raffle_draws where status = 'playing') then
    raise exception 'A draw is playing on the screen. Wait for it to finish.' using errcode = 'P0001', hint = 'busy';
  end if;
  delete from raffle_attendees where role is not null;
  delete from raffle_seals where id is not null and not exists (select 1 from raffle_draws d where d.seal_id = raffle_seals.id);
  update raffle_roles set attendee_count = 0 where role is not null;
  update raffle_settings set last_sync_count = 0 where id = 1;
end $$;

-- ------------------------------------------------------------------ function access
revoke all on function public._raffle_eligible(), public._raffle_draw_person() from public, anon, authenticated;
revoke all on function public.raffle_clear_attendees(text), public.raffle_stats() from public, anon;
grant execute on function public.raffle_clear_attendees(text), public.raffle_stats() to authenticated;
