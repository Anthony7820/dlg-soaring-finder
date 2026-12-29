-- Public community flight board, as it exists in the live project.
-- Written down after the fact (the original was made in the dashboard), so it is not in the live migration history.
create table if not exists public.flights (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  pilot text not null default 'anon',
  lat double precision not null,
  lon double precision not null,
  date date,
  aircraft text,
  max_alt_ft real,
  max_time_min real,
  notes text,
  hidden boolean not null default false,
  flagged boolean not null default false
);
alter table public.flights enable row level security;

create policy "flights public read" on public.flights for select using (true);
create policy "flights anon insert" on public.flights for insert with check (
  lat between -90 and 90 and lon between -180 and 180
  and char_length(coalesce(pilot, '')) <= 32
  and char_length(coalesce(aircraft, '')) <= 40
  and char_length(coalesce(notes, '')) <= 300
);
create policy "owner can update" on public.flights for update
  using ((auth.jwt() ->> 'email') = 'anthony7820@gmail.com') with check (true);
create policy "owner can delete" on public.flights for delete
  using ((auth.jwt() ->> 'email') = 'anthony7820@gmail.com');
