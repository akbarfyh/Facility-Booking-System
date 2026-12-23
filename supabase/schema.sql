-- =========================================================
-- GameOn – BINUS Sports Facility Booking System
-- Supabase / PostgreSQL schema
-- Run this once in Supabase: Dashboard → SQL Editor → New query → Run
-- =========================================================

-- ---------- users ----------
create table if not exists public.users (
  id              text primary key,                       -- NIM / lecturer / staff code
  name            text not null,
  role            text not null check (role in ('Student','Lecturer','Staff','Administrator','Facility Manager')),
  email           text,
  "passwordHash"  text not null,
  failed          int  not null default 0,                 -- failed login attempts
  locked          boolean not null default false           -- locked after 3 failures
);

-- ---------- sports facilities ----------
create table if not exists public.facilities (
  id        text primary key,
  name      text not null unique,
  type      text not null,
  location  text,
  status    text not null default 'Active' check (status in ('Active','Maintenance'))
);

-- ---------- bookings ----------
create table if not exists public.bookings (
  id              text primary key,
  "userId"        text not null references public.users(id) on delete cascade,
  "facilityId"    text not null references public.facilities(id) on delete cascade,
  date            date not null,
  slot            int  not null check (slot between 0 and 23),   -- start hour (BR2: 1-hour slots)
  status          text not null check (status in ('Confirmed','CheckedIn','Completed','Cancelled','Expired')),
  "createdAt"     timestamptz not null default now(),
  "checkedInAt"   timestamptz,
  "cancelledAt"   timestamptz,
  "cancelReason"  text
);

-- BR3: a court cannot be booked by more than one user for the same date and slot
create unique index if not exists one_booking_per_court
  on public.bookings ("facilityId", date, slot)
  where status in ('Confirmed','CheckedIn','Completed');

-- BR5: a user may reserve only one court in the same time slot
create unique index if not exists one_court_per_user
  on public.bookings ("userId", date, slot)
  where status in ('Confirmed','CheckedIn','Completed');

create index if not exists bookings_date_idx on public.bookings (date);

-- ---------- slots closed by the administrator ----------
create table if not exists public.blocks (
  "facilityId"  text not null references public.facilities(id) on delete cascade,
  date          date not null,
  slot          int  not null,
  reason        text,
  primary key ("facilityId", date, slot)
);

-- ---------- operating hours (BR1) ----------
create table if not exists public.settings (
  id     int primary key,
  open   int not null default 6,
  close  int not null default 19
);

-- ---------- access (prototype: the public web app may read and write) ----------
alter table public.users      enable row level security;
alter table public.facilities enable row level security;
alter table public.bookings   enable row level security;
alter table public.blocks     enable row level security;
alter table public.settings   enable row level security;

drop policy if exists "prototype access" on public.users;
drop policy if exists "prototype access" on public.facilities;
drop policy if exists "prototype access" on public.bookings;
drop policy if exists "prototype access" on public.blocks;
drop policy if exists "prototype access" on public.settings;

create policy "prototype access" on public.users      for all to anon, authenticated using (true) with check (true);
create policy "prototype access" on public.facilities for all to anon, authenticated using (true) with check (true);
create policy "prototype access" on public.bookings   for all to anon, authenticated using (true) with check (true);
create policy "prototype access" on public.blocks     for all to anon, authenticated using (true) with check (true);
create policy "prototype access" on public.settings   for all to anon, authenticated using (true) with check (true);

grant select, insert, update, delete on public.users, public.facilities, public.bookings, public.blocks, public.settings to anon, authenticated;

-- The website fills these tables with demo data automatically the first time it opens.
