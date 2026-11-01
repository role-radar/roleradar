-- job-monitor: initial schema. Multi-user from day one, single user in practice.
create extension if not exists pgcrypto;

create type ats_type as enum ('greenhouse', 'lever', 'ashby');
create type company_source as enum ('manual', 'discovery');
create type track_mode as enum ('active', 'watch', 'off');
create type match_status as enum ('new', 'sent', 'applied', 'skipped', 'watched');

create table users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  telegram_chat_id bigint unique,
  timezone text not null default 'Europe/Belgrade',
  quiet_hours int4range, -- local hours when nothing is sent, e.g. [23,8)
  created_at timestamptz not null default now()
);

create table tracks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  key text not null,
  mode track_mode not null default 'active',
  title_regex text[] not null default '{}',
  exclude_regex text[] not null default '{}',
  locations text[] not null default '{}',
  remote_ok boolean not null default true,
  score_threshold smallint not null default 6 check (score_threshold between 1 and 10),
  resume_text text,
  updated_at timestamptz not null default now(),
  unique (user_id, key)
);

create table companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  ats ats_type not null,
  slug text not null,
  source company_source not null default 'manual',
  active boolean not null default true,
  last_polled_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (ats, slug)
);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  external_id text not null,
  title text not null,
  location text,
  remote boolean,
  url text not null,
  description text,
  compensation text,
  department text,
  posted_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (company_id, external_id)
);
create index jobs_first_seen_idx on jobs (first_seen_at desc);
create index jobs_open_idx on jobs (company_id) where closed_at is null;

create table matches (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  track_key text not null,
  score smallint check (score between 1 and 10),
  reasons jsonb,
  status match_status not null default 'new',
  sent_at timestamptz,
  telegram_message_id bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, user_id)
);
create index matches_status_idx on matches (user_id, status);

create table poll_runs (
  id bigserial primary key,
  company_id uuid not null references companies(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean not null,
  jobs_seen int not null default 0,
  jobs_new int not null default 0,
  error text
);
create index poll_runs_company_idx on poll_runs (company_id, started_at desc);

-- Service role only; no anon access. RLS on, no policies => nothing readable with anon key.
alter table users enable row level security;
alter table tracks enable row level security;
alter table companies enable row level security;
alter table jobs enable row level security;
alter table matches enable row level security;
alter table poll_runs enable row level security;
