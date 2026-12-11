-- ============================================================
--  Raffle draw: database setup
--  Run once in Supabase → SQL Editor. Safe to run again.
-- ============================================================
--
--  How a draw works:
--    tablet  → rpc raffle_draw()          picks a prize + a winner, row status 'playing'
--    TV      → sees the row (Realtime, and polling as a safety net), plays it
--    TV      → rpc raffle_finish(id)      status 'done', the tablet unlocks
--
--  Every change goes through the functions below (security definer). Signed-in
--  devices may READ the raffle tables; nobody may write to them directly.
--  raffle_secrets (staff PIN, Eventegration token) is readable by no client at all.

-- ------------------------------------------------------------------ tables
create table if not exists public.raffle_settings (
  id               int primary key default 1 check (id = 1),
  event_id         text,
  name_style       text not null default 'full' check (name_style in ('full', 'short')),
  show_company     boolean not null default true,
  reveal_seconds   int not null default 8 check (reveal_seconds between 3 and 120),
  screen_seen_at   timestamptz,
  last_sync_at     timestamptz,
  last_sync_count  int,
  updated_at       timestamptz not null default now()
);
insert into public.raffle_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.raffle_secrets (
  key   text primary key,
  value text not null
);
insert into public.raffle_secrets (key, value) values ('pin', '1234') on conflict (key) do nothing;

create table if not exists public.raffle_roles (
  role            text primary key,
  enabled         boolean not null default true,
  attendee_count  int not null default 0,
  sort            int not null default 0
);

create table if not exists public.raffle_attendees (
  role         text not null,
  attendee_id  text not null,
  name         text,
  company      text,
  designation  text,
  active       boolean not null default true,   -- false = no longer in the directory
  synced_at    timestamptz not null default now(),
  primary key (role, attendee_id)
);

create table if not exists public.raffle_prizes (
  id         bigint generated always as identity primary key,
  name       text not null,
  emoji      text not null default '🎁',
  tier       text not null default '',
  color      text not null default '#c8961e',
  quantity   int not null check (quantity >= 0),
  remaining  int not null check (remaining >= 0),
  sort       int not null default 0
);

create table if not exists public.raffle_draws (
  id              bigint generated always as identity primary key,
  draw_no         int not null,
  prize_id        bigint references public.raffle_prizes (id) on delete set null,
  prize_name      text not null,
  prize_emoji     text not null,
  prize_tier      text not null,
  prize_color     text not null,
  role            text not null,
  attendee_id     text not null,
  winner_name     text,
  winner_company  text,
  status          text not null default 'playing' check (status in ('playing', 'done', 'absent')),
  redraw_of       bigint references public.raffle_draws (id) on delete set null,
  created_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists raffle_draws_status on public.raffle_draws (status);
create index if not exists raffle_draws_winner on public.raffle_draws (role, attendee_id);

-- ------------------------------------------------------------------ access
alter table public.raffle_settings  enable row level security;
alter table public.raffle_secrets   enable row level security;
alter table public.raffle_roles     enable row level security;
alter table public.raffle_attendees enable row level security;
alter table public.raffle_prizes    enable row level security;
alter table public.raffle_draws     enable row level security;

revoke all on public.raffle_settings, public.raffle_secrets, public.raffle_roles,
              public.raffle_attendees, public.raffle_prizes, public.raffle_draws from anon, authenticated;
grant select on public.raffle_settings, public.raffle_roles, public.raffle_attendees,
                public.raffle_prizes, public.raffle_draws to authenticated;
grant all on public.raffle_settings, public.raffle_secrets, public.raffle_roles,
             public.raffle_attendees, public.raffle_prizes, public.raffle_draws to service_role;

drop policy if exists raffle_read on public.raffle_settings;
drop policy if exists raffle_read on public.raffle_roles;
drop policy if exists raffle_read on public.raffle_attendees;
drop policy if exists raffle_read on public.raffle_prizes;
drop policy if exists raffle_read on public.raffle_draws;
create policy raffle_read on public.raffle_settings  for select to authenticated using (true);
create policy raffle_read on public.raffle_roles     for select to authenticated using (true);
create policy raffle_read on public.raffle_attendees for select to authenticated using (true);
create policy raffle_read on public.raffle_prizes    for select to authenticated using (true);
create policy raffle_read on public.raffle_draws     for select to authenticated using (true);
-- raffle_secrets: no policy on purpose. Only the functions below and the Edge Function read it.

-- ------------------------------------------------------------------ helpers
create or replace function public._raffle_check_pin(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_pin is null or p_pin is distinct from (select value from raffle_secrets where key = 'pin') then
    raise exception 'Wrong PIN.' using errcode = 'P0001', hint = 'bad-pin';
  end if;
end $$;

-- How long a 'playing' draw may block the next one: the animation plus the reveal,
-- with room to spare. After that it no longer counts (a TV that crashed mid-draw
-- must not freeze the raffle).
create or replace function public._raffle_stale_after() returns interval
language sql stable security definer set search_path = public as $$
  select make_interval(secs => (select reveal_seconds from raffle_settings where id = 1) + 45);
$$;

create or replace function public._raffle_expire_stale() returns void
language sql security definer set search_path = public as $$
  update raffle_draws set status = 'done', finished_at = now()
  where status = 'playing' and created_at < now() - _raffle_stale_after();
$$;

-- A random eligible attendee: role switched on, still in the directory, never drawn before
-- (winners and absent winners alike).
create or replace function public._raffle_pick_winner() returns public.raffle_attendees
language plpgsql security definer set search_path = public as $$
declare v raffle_attendees;
begin
  select a.* into v
  from raffle_attendees a
  join raffle_roles r on r.role = a.role and r.enabled
  where a.active
    and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)
  order by random()
  limit 1;
  if not found then
    raise exception 'Nobody is left to draw. Switch on more roles or refresh the attendee list.' using errcode = 'P0001', hint = 'no-attendees';
  end if;
  return v;
end $$;

create or replace function public._raffle_guard_screen() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  perform _raffle_expire_stale();
  if (select screen_seen_at from raffle_settings where id = 1) is null
     or (select screen_seen_at from raffle_settings where id = 1) < now() - interval '30 seconds' then
    raise exception 'The TV screen is not connected. Check that the display page is open.' using errcode = 'P0001', hint = 'no-screen';
  end if;
  if exists (select 1 from raffle_draws where status = 'playing') then
    raise exception 'A draw is already playing on the screen.' using errcode = 'P0001', hint = 'busy';
  end if;
end $$;

-- ------------------------------------------------------------------ the draw
create or replace function public.raffle_draw() returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare
  v_total int; v_r int; v_prize_id bigint; v_prize raffle_prizes; v_win raffle_attendees; v_row raffle_draws;
begin
  perform _raffle_guard_screen();

  -- Prize: chance = its remaining stock / all remaining stock, like tickets in a box.
  select coalesce(sum(remaining), 0) into v_total from raffle_prizes where remaining > 0;
  if v_total = 0 then
    raise exception 'All prizes have been given out.' using errcode = 'P0001', hint = 'no-prizes';
  end if;
  v_r := floor(random() * v_total)::int;
  select id into v_prize_id from (
    select id, sum(remaining) over (order by sort, id) as cum from raffle_prizes where remaining > 0
  ) x where cum > v_r order by cum limit 1;
  select * into v_prize from raffle_prizes where id = v_prize_id;

  v_win := _raffle_pick_winner();

  update raffle_prizes set remaining = remaining - 1 where id = v_prize.id;
  insert into raffle_draws (draw_no, prize_id, prize_name, prize_emoji, prize_tier, prize_color,
                            role, attendee_id, winner_name, winner_company)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_prize.id, v_prize.name, v_prize.emoji,
          v_prize.tier, v_prize.color, v_win.role, v_win.attendee_id, v_win.name, v_win.company)
  returning * into v_row;
  return v_row;
end $$;

-- The winner is not here: mark them absent and draw someone else for the SAME prize.
-- The stock is not touched (it was taken by the first draw).
create or replace function public.raffle_redraw(p_draw_id bigint) returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare v_old raffle_draws; v_win raffle_attendees; v_row raffle_draws;
begin
  perform _raffle_guard_screen();
  select * into v_old from raffle_draws where id = p_draw_id;
  if not found or v_old.status <> 'done' then
    raise exception 'That draw cannot be redrawn.' using errcode = 'P0001', hint = 'bad-draw';
  end if;
  if exists (select 1 from raffle_draws where id > v_old.id and status <> 'absent') then
    raise exception 'Only the latest winner can be redrawn.' using errcode = 'P0001', hint = 'not-latest';
  end if;

  v_win := _raffle_pick_winner();
  update raffle_draws set status = 'absent' where id = v_old.id;
  insert into raffle_draws (draw_no, prize_id, prize_name, prize_emoji, prize_tier, prize_color,
                            role, attendee_id, winner_name, winner_company, redraw_of)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_old.prize_id, v_old.prize_name, v_old.prize_emoji,
          v_old.prize_tier, v_old.prize_color, v_win.role, v_win.attendee_id, v_win.name, v_win.company, v_old.id)
  returning * into v_row;
  return v_row;
end $$;

-- The TV finished showing a draw.
create or replace function public.raffle_finish(p_draw_id bigint) returns void
language sql security definer set search_path = public as $$
  update raffle_draws set status = 'done', finished_at = now() where id = p_draw_id and status = 'playing';
$$;

-- The TV says "I'm here" every few seconds and gets back the draws it should play.
create or replace function public.raffle_screen_ping() returns setof public.raffle_draws
language plpgsql security definer set search_path = public as $$
begin
  update raffle_settings set screen_seen_at = now() where id = 1;
  perform _raffle_expire_stale();
  return query select * from raffle_draws where status = 'playing' order by id;
end $$;

-- What the tablet's main screen needs, computed with the server's clock.
create or replace function public.raffle_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_stale interval := _raffle_stale_after();
begin
  return jsonb_build_object(
    'eligible', (select count(*) from raffle_attendees a join raffle_roles r on r.role = a.role and r.enabled
                 where a.active and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)),
    'attendees', (select count(*) from raffle_attendees where active),
    'prizes_left', (select coalesce(sum(remaining), 0) from raffle_prizes),
    'prizes_total', (select coalesce(sum(quantity), 0) from raffle_prizes),
    'busy', exists (select 1 from raffle_draws where status = 'playing' and created_at >= now() - v_stale),
    'screen_online', coalesce((select screen_seen_at from raffle_settings where id = 1) >= now() - interval '30 seconds', false),
    'last_draw', (select to_jsonb(d) from raffle_draws d order by id desc limit 1)
  );
end $$;

-- ------------------------------------------------------------------ staff (PIN)
create or replace function public.raffle_check_pin(p_pin text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_sleep(0.3); -- slows down guessing
  return p_pin is not distinct from (select value from raffle_secrets where key = 'pin');
end $$;

create or replace function public.raffle_set_role(p_pin text, p_role text, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  update raffle_roles set enabled = p_enabled where role = p_role;
end $$;

-- p jsonb: any of event_id, name_style, show_company, reveal_seconds, new_pin
create or replace function public.raffle_set_settings(p_pin text, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  update raffle_settings set
    event_id       = case when p ? 'event_id' then nullif(trim(p->>'event_id'), '') else event_id end,
    name_style     = coalesce(p->>'name_style', name_style),
    show_company   = coalesce((p->>'show_company')::boolean, show_company),
    reveal_seconds = coalesce((p->>'reveal_seconds')::int, reveal_seconds),
    updated_at     = now()
  where id = 1;
  if coalesce(length(trim(p->>'new_pin')), 0) > 0 then
    if length(trim(p->>'new_pin')) < 4 then
      raise exception 'The PIN needs at least 4 characters.' using errcode = 'P0001', hint = 'short-pin';
    end if;
    update raffle_secrets set value = trim(p->>'new_pin') where key = 'pin';
  end if;
end $$;

-- Replace the prizes with a fresh list (from prizes.js) at full stock and clear the winners.
-- p_prizes: [{ name, emoji, tier, color, quantity }, ...]
create or replace function public.raffle_reset(p_pin text, p_prizes jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  if jsonb_typeof(p_prizes) <> 'array' or jsonb_array_length(p_prizes) = 0 then
    raise exception 'The prize list is empty.' using errcode = 'P0001', hint = 'no-prizes';
  end if;
  delete from raffle_draws;
  delete from raffle_prizes;
  insert into raffle_prizes (name, emoji, tier, color, quantity, remaining, sort)
  select e->>'name', coalesce(e->>'emoji', '🎁'), coalesce(e->>'tier', ''), coalesce(e->>'color', '#c8961e'),
         greatest((e->>'quantity')::int, 0), greatest((e->>'quantity')::int, 0), (ord - 1)::int
  from jsonb_array_elements(p_prizes) with ordinality as t(e, ord);
end $$;

-- ------------------------------------------------------------------ function access
revoke all on function public._raffle_check_pin(text), public._raffle_stale_after(), public._raffle_expire_stale(),
                       public._raffle_pick_winner(), public._raffle_guard_screen() from public, anon, authenticated;
revoke all on function public.raffle_draw(), public.raffle_redraw(bigint), public.raffle_finish(bigint),
                       public.raffle_screen_ping(), public.raffle_stats(), public.raffle_check_pin(text),
                       public.raffle_set_role(text, text, boolean), public.raffle_set_settings(text, jsonb),
                       public.raffle_reset(text, jsonb) from public, anon;
grant execute on function public.raffle_draw(), public.raffle_redraw(bigint), public.raffle_finish(bigint),
                          public.raffle_screen_ping(), public.raffle_stats(), public.raffle_check_pin(text),
                          public.raffle_set_role(text, text, boolean), public.raffle_set_settings(text, jsonb),
                          public.raffle_reset(text, jsonb) to authenticated;

-- ------------------------------------------------------------------ realtime
do $$
declare t text;
begin
  -- raffle_settings is left out on purpose: the TV's heartbeat updates it every few seconds.
  foreach t in array array['raffle_draws', 'raffle_roles', 'raffle_prizes'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
