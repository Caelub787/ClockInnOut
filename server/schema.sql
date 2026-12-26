-- Safe to run on every start.
create table if not exists users (
  id int generated always as identity primary key,
  name text not null,
  email text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  user_id int not null references users on delete cascade,
  expires_at timestamptz not null
);

create table if not exists businesses (
  id int generated always as identity primary key,
  name text not null,
  owner_id int not null references users,
  timezone text not null,
  pay_period text not null check (pay_period in ('weekly', 'biweekly', 'semimonthly', 'monthly')),
  -- weekly: weekday the period starts (0 is Sunday). monthly: day of the month it starts (1 to 28).
  period_day int not null default 1,
  -- biweekly: any date a period starts on
  period_anchor date not null default '2026-01-04',
  invite_code text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists members (
  business_id int not null references businesses on delete cascade,
  user_id int not null references users,
  active boolean not null default true,
  joined_at timestamptz not null default now(),
  primary key (business_id, user_id)
);

create table if not exists jobs (
  id int generated always as identity primary key,
  business_id int not null references businesses on delete cascade,
  name text not null,
  -- per_day pays once for each day worked. once pays one time for the whole job.
  pay_type text not null check (pay_type in ('hourly', 'per_day', 'once')),
  rate_cents int not null check (rate_cents >= 0),
  color int not null default 0,
  notes text not null default '',
  archived boolean not null default false
);
create index if not exists jobs_business on jobs (business_id);

-- A different rate for one person on one job
create table if not exists job_rates (
  job_id int not null references jobs on delete cascade,
  user_id int not null references users,
  rate_cents int not null check (rate_cents >= 0),
  primary key (job_id, user_id)
);

create table if not exists entries (
  id int generated always as identity primary key,
  business_id int not null references businesses on delete cascade,
  user_id int not null references users,
  job_id int not null references jobs on delete cascade,
  clock_in timestamptz not null,
  clock_out timestamptz,
  -- Pay is copied from the job at clock in, so a raise later does not change old shifts
  pay_type text not null check (pay_type in ('hourly', 'per_day', 'once')),
  rate_cents int not null check (rate_cents >= 0),
  custom_pay boolean not null default false,
  note text not null default '',
  edited boolean not null default false,
  paid_cents int,
  paid_at timestamptz,
  deleted_at timestamptz,
  check (clock_out is null or clock_out >= clock_in)
);
create index if not exists entries_business on entries (business_id, clock_in);
create unique index if not exists entries_one_open on entries (business_id, user_id)
  where clock_out is null and deleted_at is null;

create table if not exists changes (
  id int generated always as identity primary key,
  business_id int not null references businesses on delete cascade,
  entry_id int references entries on delete cascade,
  user_id int references users,
  actor_id int not null references users,
  action text not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists changes_business on changes (business_id, id desc);
create index if not exists changes_entry on changes (entry_id);

create table if not exists shifts (
  id int generated always as identity primary key,
  business_id int not null references businesses on delete cascade,
  user_id int not null references users,
  job_id int not null references jobs on delete cascade,
  day date not null,
  start_time time not null,
  end_time time not null,
  note text not null default ''
);
create index if not exists shifts_business on shifts (business_id, day);

-- Every punch a phone sends has its own key, so sending it twice on bad signal only counts once
create table if not exists punches (
  user_id int not null references users on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

-- A single shift can also pay a set amount. Swaps the old rule for one that allows it.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'entries_pay_type_v2' and conrelid = 'entries'::regclass) then
    alter table entries drop constraint if exists entries_pay_type_check;
    alter table entries add constraint entries_pay_type_v2 check (pay_type in ('hourly', 'per_day', 'once', 'shift'));
  end if;
end $$;
