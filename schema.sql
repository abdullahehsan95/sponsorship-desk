-- =====================================================================
-- Sponsorship Desk: database schema with row-level security (RLS)
-- Run once in Supabase: SQL Editor > New query > paste all > Run.
--
-- What it guarantees:
--   * A society only ever sees its own events, leads, drafts, replies,
--     files and document chunks (A2, B3).
--   * Plan limits are enforced inside the database, not by hiding buttons:
--     Free = 1 event and 10 drafts a month (A7).
--   * Only the president can approve or reject drafts; editing an approved
--     draft sends it back to pending (B7, B2).
--   * Only owners listed in app_admins can read across societies (A8).
-- =====================================================================

create extension if not exists vector;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

create table public.societies (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 2 and 120),
  university  text not null default 'LUMS',
  plan        text not null default 'free' check (plan in ('free', 'pro')),
  created_by  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);

create table public.members (
  society_id  uuid not null references public.societies(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'member' check (role in ('president', 'member')),
  email       text,
  created_at  timestamptz not null default now(),
  primary key (society_id, user_id)
);

-- Product owners (us). Add rows by hand in the SQL editor; no one can add
-- themselves from the website because this table has no policies.
create table public.app_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.events (
  id             uuid primary key default gen_random_uuid(),
  society_id     uuid not null references public.societies(id) on delete cascade,
  name           text not null check (length(trim(name)) between 2 and 160),
  start_date     date,
  end_date       date,
  audience_size  integer check (audience_size >= 0),
  venue          text,
  budget_goal    numeric(14, 2) check (budget_goal >= 0),
  notes          text,
  created_by     uuid default auth.uid() references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);

-- Filled by the set-up wizard (see "Society sign-up and set-up page").
create table public.society_profile (
  society_id          uuid primary key references public.societies(id) on delete cascade,
  events_planned      integer check (events_planned >= 0),
  funding_types       text[] not null default '{}',   -- cash, in_kind, media_barter, title, category
  amount_min          numeric(14, 2),
  amount_max          numeric(14, 2),
  past_sponsors       text,
  goal_amount         numeric(14, 2),
  sponsor_categories  text[] not null default '{}',
  tone                text check (tone in ('formal', 'friendly', 'energetic')),
  style_note          text,                            -- written by the AI, editable by the society
  updated_at          timestamptz not null default now()
);

create table public.leads (
  id                 uuid primary key default gen_random_uuid(),
  society_id         uuid not null references public.societies(id) on delete cascade,
  event_id           uuid references public.events(id) on delete set null,
  company            text not null,
  contact_name       text,
  contact_email      text,
  status             text not null default 'new'
                     check (status in ('new', 'contacted', 'interested', 'declined', 'wants_call', 'needs_human')),
  amount_mentioned   numeric(14, 2),
  last_contacted_at  timestamptz,
  contact_phone       text check (length(contact_phone) <= 40),
  contact_designation text check (length(contact_designation) <= 120),
  notes               text check (length(notes) <= 1000),
  source              text not null default 'manual' check (source in ('manual', 'import', 'reply', 'whatsapp')),
  created_at         timestamptz not null default now()
);

create table public.drafts (
  id           uuid primary key default gen_random_uuid(),
  society_id   uuid not null references public.societies(id) on delete cascade,
  lead_id      uuid references public.leads(id) on delete cascade,
  subject      text,
  body         text not null,
  status       text not null default 'pending'
               check (status in ('pending', 'approved', 'rejected', 'sent')),
  created_by   uuid default auth.uid() references auth.users(id) on delete set null,
  approved_by  uuid references auth.users(id) on delete set null,
  approved_at  timestamptz,
  sent_at      timestamptz,
  created_at   timestamptz not null default now()
);

create table public.replies (
  id           uuid primary key default gen_random_uuid(),
  society_id   uuid not null references public.societies(id) on delete cascade,
  lead_id      uuid references public.leads(id) on delete cascade,
  raw_text     text not null,
  label        text check (label in ('interested', 'declined', 'wants_call', 'needs_human')),
  amount       numeric(14, 2),
  confidence   numeric(4, 3) check (confidence between 0 and 1),
  flagged      boolean not null default false,          -- guardrail flag (B14)
  created_at   timestamptz not null default now()
);

create table public.uploaded_files (
  id            uuid primary key default gen_random_uuid(),
  society_id    uuid not null references public.societies(id) on delete cascade,
  storage_path  text not null,                          -- <society_id>/<file name>
  file_name     text not null,
  kind          text check (kind in ('deck', 'package', 'past_email', 'event_doc', 'other')),
  uploaded_by   uuid default auth.uid() references auth.users(id) on delete set null,
  created_at    timestamptz not null default now()
);

-- Knowledge-base chunks, shaped for n8n's Supabase Vector Store node
-- (content, metadata, embedding). society_id is read from metadata and
-- cannot be empty, so every chunk belongs to exactly one society.
-- 1024 = embedding size of the course "embed" model (BAAI bge-large-en-v1.5, measured 9 Dec).
create table public.doc_chunks (
  id          bigserial primary key,
  content     text not null,
  metadata    jsonb not null default '{}',
  embedding   vector(1024),
  society_id  uuid not null generated always as ((metadata ->> 'society_id')::uuid) stored
              references public.societies(id) on delete cascade,
  created_at  timestamptz not null default now()
);

-- One row per AI call, success or failure (A8, A9, A11).
create table public.ai_runs (
  id             bigserial primary key,
  society_id     uuid references public.societies(id) on delete set null,
  user_id        uuid references auth.users(id) on delete set null,
  workflow       text not null,                         -- draft_outreach, classify_reply, index_deck, digest, setup_society
  model          text,
  input_tokens   integer,
  output_tokens  integer,
  cost_pkr       numeric(12, 4),
  duration_ms    integer,
  status         text not null check (status in ('ok', 'failed')),
  error          text,
  created_at     timestamptz not null default now()
);

create index on public.members (user_id);
create index on public.events (society_id);
create index on public.leads (society_id);
create index on public.drafts (society_id, created_at);
create index on public.replies (society_id);
create index on public.uploaded_files (society_id);
create index on public.doc_chunks (society_id);
create index on public.ai_runs (society_id, created_at);
create index on public.ai_runs (status, created_at);

-- ---------------------------------------------------------------------
-- 2. Helper functions used by the policies
-- (security definer so a policy on members can check members safely)
-- ---------------------------------------------------------------------

create or replace function public.is_member(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where society_id = sid and user_id = auth.uid());
$$;

create or replace function public.is_president(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members
                 where society_id = sid and user_id = auth.uid() and role = 'president');
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- 3. Triggers
-- ---------------------------------------------------------------------

-- Whoever creates a society becomes its president.
create or replace function public.add_creator_as_president() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.members (society_id, user_id, role, email)
  values (new.id, new.created_by, 'president',
          (select email from auth.users where id = new.created_by));
  return new;
end $$;

create trigger trg_society_creator
after insert on public.societies
for each row execute function public.add_creator_as_president();

-- Free plan: 1 event.
create or replace function public.enforce_event_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p text;
  n integer;
begin
  select plan into p from public.societies where id = new.society_id;
  if p = 'free' then
    select count(*) into n from public.events where society_id = new.society_id;
    if n >= 1 then
      raise exception 'PLAN_LIMIT: The Free plan allows 1 event. Upgrade to Pro to add more.';
    end if;
  end if;
  return new;
end $$;

create trigger trg_event_limit
before insert on public.events
for each row execute function public.enforce_event_limit();

-- Free plan: 10 drafts per calendar month. Fires for n8n too.
create or replace function public.enforce_draft_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p text;
  n integer;
begin
  select plan into p from public.societies where id = new.society_id;
  if p = 'free' then
    select count(*) into n from public.drafts
    where society_id = new.society_id and created_at >= date_trunc('month', now());
    if n >= 10 then
      raise exception 'PLAN_LIMIT: The Free plan allows 10 drafts a month. Upgrade to Pro for unlimited drafts.';
    end if;
  end if;
  return new;
end $$;

create trigger trg_draft_limit
before insert on public.drafts
for each row execute function public.enforce_draft_limit();

-- Approval rules. n8n (service role, no signed-in user) may set any status.
create or replace function public.guard_draft_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  -- Editing an approved draft sends it back for approval.
  if old.status = 'approved' and new.status = 'approved'
     and (new.body is distinct from old.body or new.subject is distinct from old.subject) then
    new.status := 'pending';
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status in ('approved', 'rejected') and not public.is_president(new.society_id) then
      raise exception 'Only the society president can approve or reject drafts.';
    end if;
    if new.status = 'sent' and old.status <> 'approved' then
      raise exception 'Only approved drafts can be sent.';
    end if;
    if new.status = 'pending' and old.status = 'sent' then
      raise exception 'A sent draft cannot be reopened.';
    end if;
    if new.status = 'approved' then
      new.approved_by := auth.uid();
      new.approved_at := now();
    end if;
    if new.status = 'sent' then
      new.sent_at := now();
    end if;
  end if;
  return new;
end $$;

create trigger trg_draft_status
before update on public.drafts
for each row execute function public.guard_draft_status();

-- ---------------------------------------------------------------------
-- 4. Row-level security
-- ---------------------------------------------------------------------

alter table public.societies       enable row level security;
alter table public.members         enable row level security;
alter table public.app_admins      enable row level security;
alter table public.events          enable row level security;
alter table public.society_profile enable row level security;
alter table public.leads           enable row level security;
alter table public.drafts          enable row level security;
alter table public.replies         enable row level security;
alter table public.uploaded_files  enable row level security;
alter table public.doc_chunks      enable row level security;
alter table public.ai_runs         enable row level security;

-- societies
create policy "read own society" on public.societies for select to authenticated
  using (public.is_member(id) or created_by = auth.uid() or public.is_admin());
create policy "create a society" on public.societies for insert to authenticated
  with check (created_by = auth.uid());
create policy "president updates society" on public.societies for update to authenticated
  using (public.is_president(id)) with check (public.is_president(id));

-- members
create policy "read own society members" on public.members for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "president adds members" on public.members for insert to authenticated
  with check (public.is_president(society_id));
create policy "president changes roles" on public.members for update to authenticated
  using (public.is_president(society_id)) with check (public.is_president(society_id));
create policy "president removes, or member leaves" on public.members for delete to authenticated
  using (public.is_president(society_id) or user_id = auth.uid());

-- app_admins: no policies, so it cannot be read or changed from the website.

-- events
create policy "members read events" on public.events for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add events" on public.events for insert to authenticated
  with check (public.is_member(society_id));
create policy "members edit events" on public.events for update to authenticated
  using (public.is_member(society_id)) with check (public.is_member(society_id));
create policy "president deletes events" on public.events for delete to authenticated
  using (public.is_president(society_id));

-- society_profile
create policy "members read profile" on public.society_profile for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members create profile" on public.society_profile for insert to authenticated
  with check (public.is_member(society_id));
create policy "members edit profile" on public.society_profile for update to authenticated
  using (public.is_member(society_id)) with check (public.is_member(society_id));

-- leads
create policy "members read leads" on public.leads for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add leads" on public.leads for insert to authenticated
  with check (public.is_member(society_id));
create policy "members edit leads" on public.leads for update to authenticated
  using (public.is_member(society_id)) with check (public.is_member(society_id));
create policy "president deletes leads" on public.leads for delete to authenticated
  using (public.is_president(society_id));

-- drafts (approval rules live in trg_draft_status)
create policy "members read drafts" on public.drafts for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add drafts" on public.drafts for insert to authenticated
  with check (public.is_member(society_id) and status = 'pending');
create policy "members edit drafts" on public.drafts for update to authenticated
  using (public.is_member(society_id)) with check (public.is_member(society_id));
create policy "president deletes drafts" on public.drafts for delete to authenticated
  using (public.is_president(society_id));

-- replies
create policy "members read replies" on public.replies for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add replies" on public.replies for insert to authenticated
  with check (public.is_member(society_id));

-- uploaded_files
create policy "members read files" on public.uploaded_files for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add files" on public.uploaded_files for insert to authenticated
  with check (public.is_member(society_id));
create policy "president deletes files" on public.uploaded_files for delete to authenticated
  using (public.is_president(society_id));

-- doc_chunks: written only by n8n (service role); members may read their own.
create policy "members read chunks" on public.doc_chunks for select to authenticated
  using (public.is_member(society_id));

-- ai_runs: n8n writes with the service role. The website may log its own
-- failures (for example, n8n unreachable) for the signed-in user's society.
create policy "members read runs" on public.ai_runs for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "website logs failures" on public.ai_runs for insert to authenticated
  with check (public.is_member(society_id) and user_id = auth.uid());

-- ---------------------------------------------------------------------
-- 5. Functions the website and n8n call
-- ---------------------------------------------------------------------

-- Plan and usage for one society. Used by the site to show limits and by
-- n8n to stop before calling the model.
create or replace function public.society_usage(sid uuid)
returns table (plan text, events_count integer, drafts_this_month integer,
               event_limit integer, draft_limit integer)
language sql stable security definer set search_path = public as $$
  select s.plan,
         (select count(*)::int from public.events e where e.society_id = s.id),
         (select count(*)::int from public.drafts d
           where d.society_id = s.id and d.created_at >= date_trunc('month', now())),
         case when s.plan = 'free' then 1 end,
         case when s.plan = 'free' then 10 end
  from public.societies s
  where s.id = sid
    and (public.is_member(sid) or public.is_admin() or auth.uid() is null);
$$;

-- Owner-only overview for the admin page. Returns nothing to anyone else.
create or replace function public.admin_overview()
returns table (society uuid, society_name text, plan text, signed_up timestamptz,
               member_count integer, runs_this_month integer,
               failed_this_month integer, cost_pkr_this_month numeric)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, s.plan, s.created_at,
         (select count(*)::int from public.members m where m.society_id = s.id),
         (select count(*)::int from public.ai_runs r
           where r.society_id = s.id and r.created_at >= date_trunc('month', now())),
         (select count(*)::int from public.ai_runs r
           where r.society_id = s.id and r.status = 'failed'
             and r.created_at >= date_trunc('month', now())),
         (select coalesce(sum(r.cost_pkr), 0) from public.ai_runs r
           where r.society_id = s.id and r.created_at >= date_trunc('month', now()))
  from public.societies s
  where public.is_admin()
  order by s.created_at desc;
$$;

-- Knowledge-base search for n8n's Supabase Vector Store node
-- (set "Query Name" to match_doc_chunks, "Table Name" to doc_chunks).
-- The filter must carry society_id; without it nothing is returned.
create or replace function public.match_doc_chunks(
  query_embedding vector(1024),
  match_count integer default 5,
  filter jsonb default '{}'
)
returns table (id bigint, content text, metadata jsonb, similarity double precision)
language sql stable set search_path = public as $$
  select c.id, c.content, c.metadata, 1 - (c.embedding <=> query_embedding) as similarity
  from public.doc_chunks c
  where c.society_id = nullif(filter ->> 'society_id', '')::uuid
    and c.metadata @> filter
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

-- Table access for signed-in users (RLS above still decides which rows).
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on public.app_admins from anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. File storage: one private bucket, one folder per society
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('society-files', 'society-files', false)
on conflict (id) do nothing;

create policy "members read own society files" on storage.objects for select to authenticated
  using (bucket_id = 'society-files'
         and public.is_member(((storage.foldername(name))[1])::uuid));

create policy "members upload to own society folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'society-files'
              and public.is_member(((storage.foldername(name))[1])::uuid));

create policy "president deletes society files" on storage.objects for delete to authenticated
  using (bucket_id = 'society-files'
         and public.is_president(((storage.foldername(name))[1])::uuid));

-- ---------------------------------------------------------------------
-- 7. After running: make yourselves owners (replace the email).
-- ---------------------------------------------------------------------
-- insert into public.app_admins (user_id)
-- select id from auth.users where email = 'owner@example.com';

-- =====================================================================
-- 8. 9 December additions: team roles (president / approver / member),
--    join codes, plan switch, wizard fields, usage and admin numbers.
--    Same as supabase/migrations/20261209_day2_team_roles_and_pages.sql,
--    which is what to run on a database created before 9 December.
-- =====================================================================

-- 1. Approver role ------------------------------------------------------
alter table public.members drop constraint if exists members_role_check;
alter table public.members add constraint members_role_check
  check (role in ('president', 'approver', 'member'));

create or replace function public.is_approver(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members
                 where society_id = sid and user_id = auth.uid()
                   and role in ('president', 'approver'));
$$;

-- 2. Join codes ---------------------------------------------------------
create or replace function public.gen_join_code() returns text
language sql volatile as $$
  -- 8 characters without look-alikes (no 0/O, 1/I/L)
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 1 + floor(random() * 31)::int, 1), '')
  from generate_series(1, 8);
$$;

alter table public.societies add column if not exists join_code text;
update public.societies set join_code = public.gen_join_code() where join_code is null;
alter table public.societies alter column join_code set default public.gen_join_code();
alter table public.societies alter column join_code set not null;
create unique index if not exists societies_join_code_key on public.societies (join_code);

-- 3. Set-up wizard fields the Day 1 table didn't have ------------------
alter table public.society_profile add column if not exists president_name text;
alter table public.society_profile add column if not exists deadline date;
alter table public.society_profile add column if not exists is_sample boolean not null default false;

-- 4. Approval: president or approver -----------------------------------
create or replace function public.guard_draft_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  -- Editing an approved draft sends it back for approval.
  if old.status = 'approved' and new.status = 'approved'
     and (new.body is distinct from old.body or new.subject is distinct from old.subject) then
    new.status := 'pending';
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status in ('approved', 'rejected') and not public.is_approver(new.society_id) then
      raise exception 'Only the president or an approver can approve or reject drafts.';
    end if;
    if new.status = 'sent' and old.status <> 'approved' then
      raise exception 'Only approved drafts can be sent.';
    end if;
    if new.status = 'pending' and old.status = 'sent' then
      raise exception 'A sent draft cannot be reopened.';
    end if;
    if new.status = 'approved' then
      new.approved_by := auth.uid();
      new.approved_at := now();
    end if;
    if new.status = 'sent' then
      new.sent_at := now();
    end if;
  end if;
  return new;
end $$;

-- 5. Team size limit (fires for every insert, including n8n) -----------
create or replace function public.enforce_member_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p text;
  n integer;
begin
  select plan into p from public.societies where id = new.society_id;
  if p = 'free' then
    select count(*) into n from public.members where society_id = new.society_id;
    if n >= 2 then  -- TEAM_LIMIT_FREE
      raise exception 'PLAN_LIMIT: This society is on the Free plan, which allows a team of 2. Ask your president to upgrade to Pro to add more people.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_member_limit on public.members;
create trigger trg_member_limit
before insert on public.members
for each row execute function public.enforce_member_limit();

-- A president can't just leave: they hand over first.
create or replace function public.guard_president_leaving() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and old.role = 'president'
     and exists (select 1 from public.societies where id = old.society_id) then
    raise exception 'Hand the presidency to someone else before leaving or removing the president.';
  end if;
  return old;
end $$;

drop trigger if exists trg_president_leaving on public.members;
create trigger trg_president_leaving
before delete on public.members
for each row execute function public.guard_president_leaving();

-- Role changes and joining go through the functions below, not direct
-- writes, so nobody can make a second president or skip the team limit.
drop policy if exists "president adds members" on public.members;
drop policy if exists "president changes roles" on public.members;

-- 6. Team functions -----------------------------------------------------

-- Join a society with its code. One society per account.
create or replace function public.join_society(code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  sid uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.';
  end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'This account already belongs to a society. Sign up with another email to join a different one.';
  end if;
  select id into sid from public.societies
  where join_code = upper(regexp_replace(coalesce(code, ''), '[^A-Za-z0-9]', '', 'g'));
  if sid is null then
    raise exception 'That join code doesn''t match any society. Check it with your president.';
  end if;
  insert into public.members (society_id, user_id, role, email)
  values (sid, auth.uid(), 'member', (select email from auth.users where id = auth.uid()));
  return sid;
end $$;

-- President sets someone to approver or member.
create or replace function public.set_member_role(sid uuid, uid uuid, new_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_president(sid) then
    raise exception 'Only the president can change roles.';
  end if;
  if new_role not in ('approver', 'member') then
    raise exception 'Use "Make president" to hand over the presidency.';
  end if;
  if uid = auth.uid() then
    raise exception 'Hand the presidency to someone else first, then they can change your role.';
  end if;
  update public.members set role = new_role where society_id = sid and user_id = uid;
  if not found then
    raise exception 'That person is not in this society.';
  end if;
end $$;

-- President hands the presidency over and becomes an approver.
create or replace function public.transfer_presidency(sid uuid, uid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_president(sid) then
    raise exception 'Only the president can hand over the presidency.';
  end if;
  if uid = auth.uid() then
    raise exception 'You are already the president.';
  end if;
  if not exists (select 1 from public.members where society_id = sid and user_id = uid) then
    raise exception 'That person is not in this society.';
  end if;
  update public.members set role = 'approver' where society_id = sid and user_id = auth.uid();
  update public.members set role = 'president' where society_id = sid and user_id = uid;
end $$;

-- 7. Plan switch (test mode: no payment) -------------------------------
-- The plan only changes through change_plan(); the president can still
-- rename the society. (A column-level guard, since RLS can't see columns.)
create or replace function public.guard_society_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and current_setting('app.plan_change', true) is distinct from 'on' then
    if new.plan is distinct from old.plan then
      raise exception 'Change the plan from the Plan page.';
    end if;
    if new.created_by is distinct from old.created_by or new.join_code is distinct from old.join_code then
      raise exception 'That field can''t be changed here.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_society_update on public.societies;
create trigger trg_society_update
before update on public.societies
for each row execute function public.guard_society_update();

-- Plan switch and new join code: each sets the flag for its own update only.
-- President makes a new join code (the old one stops working).
create or replace function public.change_plan(sid uuid, new_plan text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_president(sid) then
    raise exception 'Only the president can change the plan.';
  end if;
  if new_plan not in ('free', 'pro') then
    raise exception 'Unknown plan.';
  end if;
  perform set_config('app.plan_change', 'on', true);
  update public.societies set plan = new_plan where id = sid;
  perform set_config('app.plan_change', 'off', true);
  return new_plan;
end $$;

create or replace function public.new_join_code(sid uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  c text;
begin
  if not public.is_president(sid) then
    raise exception 'Only the president can change the join code.';
  end if;
  perform set_config('app.plan_change', 'on', true);
  update public.societies set join_code = public.gen_join_code() where id = sid returning join_code into c;
  perform set_config('app.plan_change', 'off', true);
  return c;
end $$;

-- 8. Usage now includes team size --------------------------------------
drop function if exists public.society_usage(uuid);
create function public.society_usage(sid uuid)
returns table (plan text, events_count integer, drafts_this_month integer,
               event_limit integer, draft_limit integer,
               members_count integer, member_limit integer)
language sql stable security definer set search_path = public as $$
  select s.plan,
         (select count(*)::int from public.events e where e.society_id = s.id),
         (select count(*)::int from public.drafts d
           where d.society_id = s.id and d.created_at >= date_trunc('month', now())),
         case when s.plan = 'free' then 1 end,
         case when s.plan = 'free' then 10 end,
         (select count(*)::int from public.members m where m.society_id = s.id),
         case when s.plan = 'free' then 2 end
  from public.societies s
  where s.id = sid
    and (public.is_member(sid) or public.is_admin() or auth.uid() is null);
$$;

-- 9. Admin overview with usage per society ----------------------------
drop function if exists public.admin_overview();
create function public.admin_overview()
returns table (society uuid, society_name text, plan text, signed_up timestamptz,
               member_count integer, event_count integer, lead_count integer,
               drafts_this_month integer, runs_this_month integer,
               failed_this_month integer, cost_pkr_this_month numeric,
               last_active timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.name, s.plan, s.created_at,
         (select count(*)::int from public.members m where m.society_id = s.id),
         (select count(*)::int from public.events e where e.society_id = s.id),
         (select count(*)::int from public.leads l where l.society_id = s.id),
         (select count(*)::int from public.drafts d
           where d.society_id = s.id and d.created_at >= date_trunc('month', now())),
         (select count(*)::int from public.ai_runs r
           where r.society_id = s.id and r.created_at >= date_trunc('month', now())),
         (select count(*)::int from public.ai_runs r
           where r.society_id = s.id and r.status = 'failed'
             and r.created_at >= date_trunc('month', now())),
         (select coalesce(sum(r.cost_pkr), 0) from public.ai_runs r
           where r.society_id = s.id and r.created_at >= date_trunc('month', now())),
         greatest(s.created_at,
                  (select max(created_at) from public.ai_runs r where r.society_id = s.id),
                  (select max(created_at) from public.drafts d where d.society_id = s.id),
                  (select max(created_at) from public.leads l where l.society_id = s.id))
  from public.societies s
  where public.is_admin()
  order by s.created_at desc;
$$;

-- 10. Functions are for signed-in users only ---------------------------
revoke execute on function public.join_society(text) from public, anon;
revoke execute on function public.set_member_role(uuid, uuid, text) from public, anon;
revoke execute on function public.transfer_presidency(uuid, uuid) from public, anon;
revoke execute on function public.new_join_code(uuid) from public, anon;
revoke execute on function public.change_plan(uuid, text) from public, anon;
grant execute on function public.join_society(text) to authenticated;
grant execute on function public.set_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.transfer_presidency(uuid, uuid) to authenticated;
grant execute on function public.new_join_code(uuid) to authenticated;
grant execute on function public.change_plan(uuid, text) to authenticated;
grant execute on function public.society_usage(uuid) to authenticated, service_role;
grant execute on function public.admin_overview() to authenticated;

-- 11. Deleting a file also removes what the AI learned from it ----------
drop policy if exists "president deletes chunks" on public.doc_chunks;
create policy "president deletes chunks" on public.doc_chunks for delete to authenticated
  using (public.is_president(society_id));

-- ---------------------------------------------------------------------
-- 10 December: extra contacts per lead (see migrations/20261210_*)
-- ---------------------------------------------------------------------
-- 2. Extra people at a company (for example "speak to my colleague Hira",
--    found in a sponsor's reply). One row per person; the lead keeps the
--    main contact. Ready for reply contact-extraction; nothing writes it yet.
create table if not exists public.lead_contacts (
  id           uuid primary key default gen_random_uuid(),
  society_id   uuid not null references public.societies(id) on delete cascade,
  lead_id      uuid not null references public.leads(id) on delete cascade,
  name         text check (length(name) <= 120),
  designation  text check (length(designation) <= 120),
  email        text check (length(email) <= 200),
  phone        text check (length(phone) <= 40),
  source       text not null default 'manual' check (source in ('manual', 'reply', 'whatsapp', 'import')),
  reply_id     uuid references public.replies(id) on delete set null,
  created_at   timestamptz not null default now(),
  check (coalesce(email, phone) is not null)
);
create index if not exists lead_contacts_lead_idx on public.lead_contacts (lead_id);
create index if not exists lead_contacts_society_idx on public.lead_contacts (society_id);

alter table public.lead_contacts enable row level security;
drop policy if exists "members read lead contacts" on public.lead_contacts;
drop policy if exists "members add lead contacts" on public.lead_contacts;
drop policy if exists "members edit lead contacts" on public.lead_contacts;
drop policy if exists "president deletes lead contacts" on public.lead_contacts;
create policy "members read lead contacts" on public.lead_contacts for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "members add lead contacts" on public.lead_contacts for insert to authenticated
  with check (public.is_member(society_id));
create policy "members edit lead contacts" on public.lead_contacts for update to authenticated
  using (public.is_member(society_id)) with check (public.is_member(society_id));
create policy "president deletes lead contacts" on public.lead_contacts for delete to authenticated
  using (public.is_president(society_id));
grant select, insert, update, delete on public.lead_contacts to authenticated;
grant all on public.lead_contacts to service_role;


-- ---------------------------------------------------------------------
-- 11 December: desk inbox and society email (same as migrations/20261211_desk_inbox_and_society_email.sql)
-- ---------------------------------------------------------------------

-- The society's own inbox. It gets a copy (CC) of every email the desk sends for the society.
alter table public.societies add column if not exists contact_email text;
alter table public.societies drop constraint if exists societies_contact_email_check;
alter table public.societies add constraint societies_contact_email_check
  check (contact_email is null or (length(contact_email) <= 200 and contact_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'));

-- Where a reply came from. Pasted replies keep the defaults; workflow 8 fills these for emails it reads itself.
alter table public.replies add column if not exists source text not null default 'paste';
alter table public.replies drop constraint if exists replies_source_check;
alter table public.replies add constraint replies_source_check check (source in ('paste', 'inbox'));
alter table public.replies add column if not exists channel text;
alter table public.replies drop constraint if exists replies_channel_check;
alter table public.replies add constraint replies_channel_check check (channel is null or channel in ('email', 'whatsapp'));
-- The email's Message-ID, so the same email is never read twice.
alter table public.replies add column if not exists message_id text;
create unique index if not exists replies_message_id_key on public.replies (message_id) where message_id is not null;
create index if not exists replies_lead_idx on public.replies (lead_id);

-- Who the desk actually emailed (the test address while TEST_MODE is on), for the Mail record page.
alter table public.drafts add column if not exists sent_to text;
alter table public.drafts add column if not exists sent_via text;
alter table public.drafts drop constraint if exists drafts_sent_via_check;
alter table public.drafts add constraint drafts_sent_via_check check (sent_via is null or sent_via in ('desk', 'manual', 'whatsapp'));


-- ---------------------------------------------------------------------------------------------
-- 20261216 (OI-1, 12 Dec): what the society is and does, so drafts never guess it from the name.
-- Same as migrations/20261216_society_about.sql.
alter table public.society_profile add column if not exists society_type text;
alter table public.society_profile drop constraint if exists society_profile_society_type_check;
alter table public.society_profile add constraint society_profile_society_type_check
  check (society_type is null or society_type in (
    'arts_culture', 'business_finance', 'community_service', 'debating_literary', 'film_media',
    'music_performing', 'religious', 'science_tech', 'sports', 'other'));
alter table public.society_profile add column if not exists about text;
alter table public.society_profile drop constraint if exists society_profile_about_check;
alter table public.society_profile add constraint society_profile_about_check
  check (about is null or length(about) <= 400);
