-- DialectLive database. Paste this whole file into Supabase > SQL Editor > Run.
-- It is safe to run again: nothing that already exists is lost.
--
-- Row Level Security (RLS) is what keeps users apart. The browser talks to the
-- database directly with a PUBLIC key, so these policies, and not the frontend,
-- are the thing that stops one user from reading another user's history.

-- ------------------------------------------------------------ tables ----

create table if not exists public.practice_sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  language      text not null check (length(language) <= 60),
  dialect       text not null check (length(dialect) <= 80),
  scenario      text not null check (length(scenario) <= 200),
  proficiency   text not null default '' check (length(proficiency) <= 40),
  user_turns    integer not null default 0 check (user_turns between 0 and 100000),
  clean_turns   integer not null default 0 check (clean_turns between 0 and 100000),
  -- Text only. Voice recordings are never stored.
  transcript    jsonb not null default '[]'::jsonb
                check (jsonb_typeof(transcript) = 'array' and length(transcript::text) <= 400000)
);

create index if not exists practice_sessions_user_created
  on public.practice_sessions (user_id, created_at desc);

-- One row per started conversation; used only for the daily limit.
create table if not exists public.session_claims (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  claimed_at  timestamptz not null default now()
);

create index if not exists session_claims_user_time
  on public.session_claims (user_id, claimed_at desc);

-- ------------------------------------------------ who can see what ----

alter table public.practice_sessions enable row level security;
alter table public.session_claims    enable row level security;

revoke all on public.practice_sessions from anon, authenticated;
revoke all on public.session_claims    from anon, authenticated;
grant select, delete on public.practice_sessions to authenticated;
-- user_id and the timestamps are set by the database, never by the browser.
grant insert (id, language, dialect, scenario, proficiency, user_turns, clean_turns, transcript)
  on public.practice_sessions to authenticated;
grant update (id, language, dialect, scenario, proficiency, user_turns, clean_turns, transcript)
  on public.practice_sessions to authenticated;
-- session_claims has no grants and no policies on purpose: only the function
-- below may touch it, so nobody can reset their own daily limit.

drop policy if exists "read own sessions"   on public.practice_sessions;
drop policy if exists "add own sessions"    on public.practice_sessions;
drop policy if exists "change own sessions" on public.practice_sessions;
drop policy if exists "delete own sessions" on public.practice_sessions;

create policy "read own sessions" on public.practice_sessions
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own sessions" on public.practice_sessions
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own sessions" on public.practice_sessions
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own sessions" on public.practice_sessions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------- triggers ----

-- Keep each user's newest 200 sessions, so one account can't fill the database.
create or replace function public.tidy_practice_sessions()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.practice_sessions
  where id in (
    select id from public.practice_sessions
    where user_id = new.user_id
    order by created_at desc, id
    offset 200
  );
  return null;
end $$;

drop trigger if exists tidy_practice_sessions on public.practice_sessions;
create trigger tidy_practice_sessions after insert on public.practice_sessions
  for each row execute function public.tidy_practice_sessions();

create or replace function public.touch_practice_session()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists touch_practice_session on public.practice_sessions;
create trigger touch_practice_session before update on public.practice_sessions
  for each row execute function public.touch_practice_session();

-- --------------------------------------------------------- functions ----

-- Called by the backend, as the signed-in user, before every conversation.
-- Change `daily_limit` to allow more or fewer sessions in any 24 hours.
create or replace function public.claim_practice_session()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  daily_limit constant integer := 20;
  me   uuid := auth.uid();
  used integer;
begin
  if me is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  -- One at a time per user, so two simultaneous requests can't both pass.
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  delete from public.session_claims
    where user_id = me and claimed_at < now() - interval '24 hours';
  select count(*) into used from public.session_claims where user_id = me;
  if used >= daily_limit then
    return jsonb_build_object('allowed', false, 'used', used, 'limit', daily_limit);
  end if;
  insert into public.session_claims (user_id) values (me);
  return jsonb_build_object('allowed', true, 'used', used + 1, 'limit', daily_limit);
end $$;

-- "Delete my account" in the app. Removes the user and, through the foreign
-- keys above, everything stored about them.
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.claim_practice_session() from public, anon;
revoke all on function public.delete_my_account()      from public, anon;
revoke all on function public.tidy_practice_sessions() from public, anon, authenticated;
revoke all on function public.touch_practice_session() from public, anon, authenticated;
grant execute on function public.claim_practice_session() to authenticated;
grant execute on function public.delete_my_account()      to authenticated;
