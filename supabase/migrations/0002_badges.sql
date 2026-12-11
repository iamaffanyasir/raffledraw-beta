-- ============================================================
--  Raffle draw: no prizes, the TV shows the winner's badge
--  Run once in Supabase → SQL Editor, after 0001_raffle.sql. Safe to run again.
-- ============================================================
--
--  A draw now picks only a person: a random attendee from the roles that are switched on,
--  never drawn before. The prize table and the prize columns of a draw are removed.

-- ------------------------------------------------------------------ tables
alter table public.raffle_attendees add column if not exists country text;

alter table public.raffle_draws add column if not exists winner_designation text;
alter table public.raffle_draws add column if not exists winner_country text;

drop function if exists public.raffle_reset(text, jsonb);
alter table public.raffle_draws drop column if exists prize_id;
alter table public.raffle_draws drop column if exists prize_name;
alter table public.raffle_draws drop column if exists prize_emoji;
alter table public.raffle_draws drop column if exists prize_tier;
alter table public.raffle_draws drop column if exists prize_color;
drop table if exists public.raffle_prizes;   -- also leaves the realtime publication

-- ------------------------------------------------------------------ the draw
create or replace function public.raffle_draw() returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare v_win raffle_attendees; v_row raffle_draws;
begin
  perform _raffle_guard_screen();
  v_win := _raffle_pick_winner();
  insert into raffle_draws (draw_no, role, attendee_id, winner_name, winner_company, winner_designation, winner_country)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_win.role, v_win.attendee_id,
          v_win.name, v_win.company, v_win.designation, v_win.country)
  returning * into v_row;
  return v_row;
end $$;

-- The winner is not here: mark them absent and draw someone else.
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
  insert into raffle_draws (draw_no, role, attendee_id, winner_name, winner_company, winner_designation, winner_country, redraw_of)
  values ((select coalesce(max(draw_no), 0) + 1 from raffle_draws), v_win.role, v_win.attendee_id,
          v_win.name, v_win.company, v_win.designation, v_win.country, v_old.id)
  returning * into v_row;
  return v_row;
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
    'winners', (select count(*) from raffle_draws where status <> 'absent'),
    'busy', exists (select 1 from raffle_draws where status = 'playing' and created_at >= now() - v_stale),
    'screen_online', coalesce((select screen_seen_at from raffle_settings where id = 1) >= now() - interval '30 seconds', false),
    'last_draw', (select to_jsonb(d) from raffle_draws d order by id desc limit 1)
  );
end $$;

-- Start over: clear the winners list, so everyone can be drawn again. Attendees and role switches stay.
create or replace function public.raffle_reset(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  delete from raffle_draws;
end $$;

-- ------------------------------------------------------------------ function access
revoke all on function public.raffle_reset(text) from public, anon;
grant execute on function public.raffle_draw(), public.raffle_redraw(bigint), public.raffle_stats(),
                          public.raffle_reset(text) to authenticated;
