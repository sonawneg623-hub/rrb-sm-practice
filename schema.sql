-- Run this once in Supabase: SQL Editor > New query > Run
create extension if not exists "pgcrypto";

create table if not exists papers (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  n_questions int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists questions (
  id uuid primary key default gen_random_uuid(),
  paper_id uuid not null references papers(id) on delete cascade,
  qno int,
  subject text not null,
  text text not null,
  options jsonb not null,            -- ["opt A","opt B","opt C","opt D"]
  answer int,                        -- 0..3 (A..D)
  explanation text
);
create index if not exists questions_subject_idx on questions(subject);
create index if not exists questions_paper_idx on questions(paper_id);

create table if not exists attempts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  title text,
  config jsonb not null,
  score numeric not null,
  max_score numeric not null,
  correct int not null,
  wrong int not null,
  skipped int not null,
  total int not null,
  time_taken int not null,           -- seconds
  per_subject jsonb not null,
  review jsonb not null              -- [{id, chosen, correct}]
);

-- Only your server (service_role key) talks to the DB, so lock out the public API.
alter table papers enable row level security;
alter table questions enable row level security;
alter table attempts enable row level security;

-- Give the server-side service_role key access (needed on newer Supabase projects)
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- ===== Upgrade for topic practice (safe to run on an existing database) =====
alter table questions add column if not exists topic text;
create index if not exists questions_topic_idx on questions(subject, topic);

-- ===== Upgrade for graphs / figures (safe to run on an existing database) =====
alter table questions add column if not exists image text;

-- ===== Upgrade for optional AI analysis of a finished test (safe to run on an existing database) =====
alter table attempts add column if not exists ai jsonb;
