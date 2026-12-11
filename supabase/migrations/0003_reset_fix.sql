-- Clear winners: Supabase refuses a DELETE without a WHERE clause (pg-safeupdate),
-- so the reset names every row explicitly.
create or replace function public.raffle_reset(p_pin text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform _raffle_check_pin(p_pin);
  perform pg_advisory_xact_lock(hashtext('raffle_draw'));
  update raffle_draws set redraw_of = null where redraw_of is not null;
  delete from raffle_draws where id is not null;
end $$;

revoke all on function public.raffle_reset(text) from public, anon;
grant execute on function public.raffle_reset(text) to authenticated;
