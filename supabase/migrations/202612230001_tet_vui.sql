create extension if not exists pgcrypto with schema extensions;

create table if not exists public.game_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text not null,
  coins bigint not null default 2000 check (coins between 0 and 2000000000),
  avatar text not null default '',
  role text not null default 'member' check (role in ('member', 'admin')),
  created_at timestamptz not null default now()
);

create unique index if not exists game_profiles_username_lower_idx
  on public.game_profiles (lower(username));

insert into public.game_profiles (user_id, username)
select users.id, btrim(users.raw_user_meta_data ->> 'username')
from auth.users as users
where users.raw_user_meta_data ->> 'username' is not null
  and length(btrim(users.raw_user_meta_data ->> 'username')) between 3 and 24
  and btrim(users.raw_user_meta_data ->> 'username') ~ '^[[:alnum:]_-]+$'
  and not exists (
    select 1
    from public.game_profiles as profile
    where profile.user_id = users.id
       or lower(profile.username) = lower(btrim(users.raw_user_meta_data ->> 'username'))
  )
on conflict (user_id) do nothing;

create or replace function public.create_game_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  new_username text := btrim(new.raw_user_meta_data ->> 'username');
begin
  if new_username is null or length(new_username) < 3 or length(new_username) > 24
     or new_username !~ '^[[:alnum:]_-]+$' then
    raise exception 'Tên tài khoản không hợp lệ.';
  end if;

  insert into public.game_profiles (user_id, username)
  values (new.id, new_username);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_game_profile on auth.users;
create trigger on_auth_user_created_game_profile
  after insert on auth.users
  for each row execute function public.create_game_profile();

create table if not exists public.game_state (
  id boolean primary key default true check (id),
  version bigint not null default 0,
  rooms jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.game_state (id, version, rooms)
values (true, 0, '[]'::jsonb)
on conflict (id) do nothing;

alter table public.game_profiles enable row level security;
alter table public.game_state enable row level security;

revoke all on public.game_profiles from anon, authenticated;
revoke all on public.game_state from anon, authenticated;
grant all on public.game_profiles to service_role;
grant all on public.game_state to service_role;

notify pgrst, 'reload schema';
