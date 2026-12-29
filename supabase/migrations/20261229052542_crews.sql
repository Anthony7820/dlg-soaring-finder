-- Private crews: invite-only groups with their own flight board.
-- Everything is members-only through row-level security. Creating a crew, making an invite and
-- joining go through functions, so nobody can add themselves to a crew by writing to a table.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;

-- ---------------------------------------------------------------- tables
create table public.pilots (
  id uuid primary key references auth.users (id) on delete cascade,
  handle text not null check (handle = btrim(handle) and char_length(handle) between 2 and 24),
  created_at timestamptz not null default now()
);

create table public.crews (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 2 and 40),
  owner_id uuid not null references public.pilots (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index crews_owner_idx on public.crews (owner_id);

create table public.crew_members (
  crew_id uuid not null references public.crews (id) on delete cascade,
  pilot_id uuid not null references public.pilots (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (crew_id, pilot_id)
);
create index crew_members_pilot_idx on public.crew_members (pilot_id);

create table public.crew_invites (
  id uuid primary key default gen_random_uuid(),
  crew_id uuid not null references public.crews (id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  max_uses int not null check (max_uses between 1 and 50),
  uses int not null default 0
);
create index crew_invites_crew_idx on public.crew_invites (crew_id);

create table public.crew_flights (
  id uuid primary key default gen_random_uuid(),
  crew_id uuid not null references public.crews (id) on delete cascade,
  pilot_id uuid not null references public.pilots (id) on delete cascade,
  flown_on date not null,
  secs int check (secs between 1 and 36000),
  launch_ft int check (launch_ft between 1 and 1500),
  spot text check (char_length(spot) <= 60),
  lat double precision check (lat between -90 and 90),
  lon double precision check (lon between -180 and 180),
  notes text check (char_length(notes) <= 200),
  created_at timestamptz not null default now(),
  check (secs is not null or launch_ft is not null),
  check ((lat is null) = (lon is null))
);
create index crew_flights_board_idx on public.crew_flights (crew_id, flown_on desc);
create index crew_flights_pilot_idx on public.crew_flights (pilot_id);

-- ---------------------------------------------------------------- access helpers
-- security definer so the policies can look at membership without recursing into themselves
create function private.is_member(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.crew_members m where m.crew_id = c and m.pilot_id = (select auth.uid()));
$$;

create function private.is_owner(c uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.crews k where k.id = c and k.owner_id = (select auth.uid()));
$$;

-- someone in one of my crews, or who left flights on one of my boards
create function private.can_see_pilot(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.crew_members me
    where me.pilot_id = (select auth.uid())
      and (exists (select 1 from public.crew_members m where m.crew_id = me.crew_id and m.pilot_id = p)
        or exists (select 1 from public.crew_flights f where f.crew_id = me.crew_id and f.pilot_id = p)));
$$;

-- ---------------------------------------------------------------- actions
create function private.create_crew(crew_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); new_id uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  perform 1 from public.pilots where id = me for update;
  if not found then raise exception 'Pick a handle first'; end if;
  if (select count(*) from public.crews where owner_id = me) >= 5 then
    raise exception 'You can run 5 crews at most';
  end if;
  insert into public.crews (name, owner_id) values (btrim(crew_name), me) returning id into new_id;
  insert into public.crew_members (crew_id, pilot_id) values (new_id, me);
  return new_id;
end $$;

create function private.create_invite(crew uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare new_code text;
begin
  if not private.is_owner(crew) then raise exception 'Only the crew owner can invite'; end if;
  -- one live link per crew: making a new one kills the old one
  delete from public.crew_invites where crew_id = crew;
  new_code := substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 24);
  insert into public.crew_invites (crew_id, code, expires_at, max_uses)
    values (crew, new_code, now() + interval '7 days', 10);
  return new_code;
end $$;

-- what an invite link shows before you sign in: only someone holding a live code gets an answer
create function private.peek_invite(invite_code text) returns table (crew_name text, invited_by text)
language sql stable security definer set search_path = '' as $$
  select k.name, p.handle
  from public.crew_invites i
  join public.crews k on k.id = i.crew_id
  join public.pilots p on p.id = k.owner_id
  where i.code = invite_code and i.expires_at > now() and i.uses < i.max_uses;
$$;

create function private.join_crew(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); inv public.crew_invites;
begin
  if me is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.pilots where id = me) then raise exception 'Pick a handle first'; end if;
  select * into inv from public.crew_invites where code = invite_code for update;
  if not found then raise exception 'That invite is no longer good'; end if;
  if exists (select 1 from public.crew_members where crew_id = inv.crew_id and pilot_id = me) then
    return inv.crew_id;   -- already in: don't burn a use
  end if;
  if inv.expires_at <= now() or inv.uses >= inv.max_uses then
    raise exception 'That invite is no longer good';
  end if;
  insert into public.crew_members (crew_id, pilot_id) values (inv.crew_id, me);
  update public.crew_invites set uses = uses + 1 where id = inv.id;
  return inv.crew_id;
end $$;

-- the API only exposes the public schema, so these are thin doors to the functions above
create function public.create_crew(crew_name text) returns uuid
  language sql security invoker set search_path = '' as $$ select private.create_crew(crew_name) $$;
create function public.create_invite(crew uuid) returns text
  language sql security invoker set search_path = '' as $$ select private.create_invite(crew) $$;
create function public.peek_invite(invite_code text) returns table (crew_name text, invited_by text)
  language sql stable security invoker set search_path = '' as $$ select * from private.peek_invite(invite_code) $$;
create function public.join_crew(invite_code text) returns uuid
  language sql security invoker set search_path = '' as $$ select private.join_crew(invite_code) $$;

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_member(uuid), private.is_owner(uuid), private.can_see_pilot(uuid),
  private.create_crew(text), private.create_invite(uuid), private.join_crew(text) to authenticated;
grant execute on function private.peek_invite(text) to anon, authenticated;

revoke all on function public.create_crew(text), public.create_invite(uuid), public.join_crew(text),
  public.peek_invite(text) from public, anon, authenticated;
grant execute on function public.create_crew(text), public.create_invite(uuid), public.join_crew(text) to authenticated;
grant execute on function public.peek_invite(text) to anon, authenticated;

-- ---------------------------------------------------------------- who can touch what
revoke all on public.pilots, public.crews, public.crew_members, public.crew_invites, public.crew_flights
  from anon, authenticated;
grant select, insert (id, handle), update (handle) on public.pilots to authenticated;
grant select, update (name), delete on public.crews to authenticated;
grant select, delete on public.crew_members to authenticated;
grant select, delete on public.crew_invites to authenticated;
grant select, delete, insert (crew_id, pilot_id, flown_on, secs, launch_ft, spot, lat, lon, notes)
  on public.crew_flights to authenticated;

alter table public.pilots enable row level security;
alter table public.crews enable row level security;
alter table public.crew_members enable row level security;
alter table public.crew_invites enable row level security;
alter table public.crew_flights enable row level security;

create policy "see yourself and crewmates" on public.pilots for select to authenticated
  using (id = (select auth.uid()) or private.can_see_pilot(id));
create policy "create your own handle" on public.pilots for insert to authenticated
  with check (id = (select auth.uid()));
create policy "change your own handle" on public.pilots for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "members see the crew" on public.crews for select to authenticated
  using (private.is_member(id));
create policy "owner renames the crew" on public.crews for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "owner deletes the crew" on public.crews for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "members see members" on public.crew_members for select to authenticated
  using (private.is_member(crew_id));
create policy "leave, or be removed by the owner" on public.crew_members for delete to authenticated
  using (case when private.is_owner(crew_id) then pilot_id <> (select auth.uid())
              else pilot_id = (select auth.uid()) end);

create policy "owner sees the invite" on public.crew_invites for select to authenticated
  using (private.is_owner(crew_id));
create policy "owner revokes the invite" on public.crew_invites for delete to authenticated
  using (private.is_owner(crew_id));

create policy "members see flights" on public.crew_flights for select to authenticated
  using (private.is_member(crew_id));
create policy "members log their own flights" on public.crew_flights for insert to authenticated
  with check (pilot_id = (select auth.uid()) and private.is_member(crew_id));
create policy "delete your own flight, owner any" on public.crew_flights for delete to authenticated
  using (private.is_member(crew_id) and (pilot_id = (select auth.uid()) or private.is_owner(crew_id)));

-- removing someone also kills the live invite link, so they can't walk back in with it
create function private.kill_invite_on_removal() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is distinct from old.pilot_id then
    delete from public.crew_invites where crew_id = old.crew_id;
  end if;
  return old;
end $$;
revoke all on function private.kill_invite_on_removal() from public, anon, authenticated;
create trigger kill_invite_on_removal after delete on public.crew_members
  for each row execute function private.kill_invite_on_removal();
