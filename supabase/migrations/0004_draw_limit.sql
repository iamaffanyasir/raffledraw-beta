-- ============================================================
--  Raffle draw: a limit on the number of draws (default 2)
--  Run once in Supabase → SQL Editor, after 0003_reset_fix.sql. Safe to run again.
-- ============================================================
--
--  raffle_settings.max_draws is how many winners the raffle has. Once that many draws are made
--  (a winner marked "not here" does not count), raffle_draw refuses every new draw, whatever
--  the tablet does. Redraw for an absent winner still works: it replaces that winner, so the
--  count stays the same. Clear winners starts over.

alter table public.raffle_settings add column if not exists max_draws int not null default 2;
do $$ begin
  alter table public.raffle_settings add constraint raffle_settings_max_draws check (max_draws between 1 and 500);
exception when duplicate_object then null; end $$;

-- ------------------------------------------------------------------ the draw, now with the limit
create or replace function public.raffle_draw() returns public.raffle_draws
language plpgsql security definer set search_path = public as $$
declare v_win raffle_attendees; v_row raffle_draws; v_max int;
begin
  perform _raffle_guard_screen();   -- also takes the draw lock, so two draws can never pass the check together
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

-- ------------------------------------------------------------------ stats: add the limit
create or replace function public.raffle_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_stale interval := _raffle_stale_after();
begin
  return jsonb_build_object(
    'eligible', (select count(*) from raffle_attendees a join raffle_roles r on r.role = a.role and r.enabled
                 where a.active and not exists (select 1 from raffle_draws d where d.role = a.role and d.attendee_id = a.attendee_id)),
    'attendees', (select count(*) from raffle_attendees where active),
    'winners', (select count(*) from raffle_draws where status <> 'absent'),
    'max_draws', (select max_draws from raffle_settings where id = 1),
    'busy', exists (select 1 from raffle_draws where status = 'playing' and created_at >= now() - v_stale),
    'screen_online', coalesce((select screen_seen_at from raffle_settings where id = 1) >= now() - interval '30 seconds', false),
    'last_draw', (select to_jsonb(d) from raffle_draws d order by id desc limit 1)
  );
end $$;

-- ------------------------------------------------------------------ settings: max_draws
create or replace function public.raffle_set_settings(p_pin text, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  update raffle_settings set
    event_id       = case when p ? 'event_id' then nullif(trim(p->>'event_id'), '') else event_id end,
    name_style     = coalesce(p->>'name_style', name_style),
    show_company   = coalesce((p->>'show_company')::boolean, show_company),
    reveal_seconds = coalesce((p->>'reveal_seconds')::int, reveal_seconds),
    max_draws      = coalesce((p->>'max_draws')::int, max_draws),
    updated_at     = now()
  where id = 1;
  if coalesce(length(trim(p->>'new_pin')), 0) > 0 then
    if length(trim(p->>'new_pin')) < 4 then
      raise exception 'The PIN needs at least 4 characters.' using errcode = 'P0001', hint = 'short-pin';
    end if;
    update raffle_secrets set value = trim(p->>'new_pin') where key = 'pin';
  end if;
end $$;

revoke all on function public.raffle_draw(), public.raffle_stats(), public.raffle_set_settings(text, jsonb) from public, anon;
grant execute on function public.raffle_draw(), public.raffle_stats(), public.raffle_set_settings(text, jsonb) to authenticated;
