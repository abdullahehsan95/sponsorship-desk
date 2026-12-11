-- P0-8 safe email sending, version 4 (11 Dec). FOR REVIEW. NOT APPROVED FOR PRODUCTION. Do not run.
-- Repo copy on the unmerged branch: migrations/20261215_safe_email_sending.sql
--
-- Design: atomic CLAIM -> SEND -> FINISH -> HUMAN RECONCILIATION if uncertain. Nothing is ever unlocked by a timer.
--
-- Trust boundary (stated plainly): every rule below applies to the API roles (anon, authenticated, service_role)
-- and to ordinary SQL. A Supabase DATABASE OWNER / superuser is trusted: they can disable triggers, set
-- session_replication_role, or change these functions. Nothing here claims to stop the database owner.
--
-- Changes from v3 (waleed's security review, 11 Dec 4:24 AM PKT):
--   * finish_draft_send: 'not_sent' is accepted only when the transport shows NO recipient accepted: an explicit,
--     empty accepted list, no message id, no 2xx code, and a definite failure category. Any accepted address,
--     message id or 2xx reply with 'not_sent' is contradictory -> 'unknown', lock kept. Partial acceptance:
--     To accepted + CC rejected = sent (CC result recorded); CC accepted + To rejected = unknown, lock kept.
--     Accepted and rejected lists are stored.
--   * Reconciliation: the owner records what the actual n8n execution and its SMTP node show
--     (record_owner_send_evidence, append-only table send_owner_evidence). An approver can release a draft as
--     "not sent" only when stored owner evidence shows no acceptance AND the approver confirms they checked the
--     desk Sent folder themselves. No client evidence string is trusted as proof. Works for drafts that became
--     'send_unknown' through finish_draft_send as well as through mark_send_unknown.
--   * Explicit existence and consistency checks for attempt, draft and society in every function.
--   * drafts.send_attempt_id references send_attempts (ON DELETE RESTRICT): the audit row of a locked draft
--     cannot be deleted. The claim refuses a missing/invalid n8n execution id (column is NOT NULL).
--   * drafts_send_lock_check: a send_attempt_id exists exactly when the draft is 'sending' or 'send_unknown'
--     (a sent draft can't keep one).
--   * Refuses to install unless exactly ONE check constraint exists on drafts.status; that one is saved and the
--     rollback restores it.
--   * Manual "Mark as sent" for an EMAIL is refused while test mode is on (only the desk Gmail may receive test
--     email) and needs the approved recipient snapshot (no fallback to the company's current address).
--   * Privileges stated and checked for every role, table and function (see the safety net at the end).
--   * 11 Dec targeted patch (finding B): finish_draft_send judges "any sign of acceptance" from the RAW accepted list,
--     message id and code BEFORE cleaning, so a malformed accepted address or message id can never produce 'not_sent'.

begin;

-- 0. Preconditions. Refuse (nothing changed) unless the database is exactly as expected.
do $$
declare n int; st smallint;
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'drafts' and column_name = 'send_attempt_id') then
    raise exception 'P0-8 stopped: it is already installed (drafts.send_attempt_id exists). Nothing was changed.';
  end if;
  if to_regprocedure('public.guard_draft_status()') is null
     or not exists (select 1 from pg_trigger where tgname = 'trg_draft_status' and tgrelid = 'public.drafts'::regclass) then
    raise exception 'P0-8 stopped: the draft rules function or trigger is missing. Nothing was changed.';
  end if;
  select attnum into st from pg_attribute where attrelid = 'public.drafts'::regclass and attname = 'status' and not attisdropped;
  select count(*) into n from pg_constraint c
   where c.conrelid = 'public.drafts'::regclass and c.contype = 'c' and st = any (c.conkey);
  if n <> 1 then
    raise exception 'P0-8 stopped: expected exactly one check constraint on drafts.status, found %. Nothing was changed.', n;
  end if;
end $$;

-- Saved definitions for the rollback (restored exactly). Not readable by any API role.
create table public.p08_install_info (
  id                  boolean primary key default true check (id),
  installed_at        timestamptz not null default now(),
  guard_functiondef   text not null,     -- pg_get_functiondef(guard_draft_status) before P0-8
  guard_md5           text not null,     -- md5 of the above (compare with row I of the inspection output)
  trigger_def         text not null,     -- pg_get_triggerdef(trg_draft_status) before P0-8
  status_check_name   text not null,     -- the ONE check constraint on drafts.status before P0-8
  status_check_def    text not null
);
insert into public.p08_install_info (guard_functiondef, guard_md5, trigger_def, status_check_name, status_check_def)
select pg_get_functiondef('public.guard_draft_status()'::regprocedure),
       md5(pg_get_functiondef('public.guard_draft_status()'::regprocedure)),
       (select pg_get_triggerdef(t.oid) from pg_trigger t where t.tgname = 'trg_draft_status' and t.tgrelid = 'public.drafts'::regclass),
       c.conname, pg_get_constraintdef(c.oid)
from pg_constraint c
where c.conrelid = 'public.drafts'::regclass and c.contype = 'c'
  and (select attnum from pg_attribute where attrelid = 'public.drafts'::regclass and attname = 'status') = any (c.conkey);
do $$ begin
  if (select count(*) from public.p08_install_info) <> 1 or (select trigger_def from public.p08_install_info) is null then
    raise exception 'P0-8 stopped: could not save the current draft rules, trigger or status check. Nothing was changed.';
  end if;
end $$;
alter table public.p08_install_info enable row level security;
revoke all on public.p08_install_info from public, anon, authenticated, service_role;

-- 1. Settings: kill switch, the database's own test-mode lock, the secret for the send functions (one row).
create table if not exists public.send_settings (   -- kept by a rollback, reused by a re-install
  id              boolean primary key default true check (id),
  sending_enabled boolean not null default false,
  test_mode       boolean not null default true,
  test_recipient  text not null check (test_recipient ~* '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'),
  -- Only the send functions read this. The draft rules accept a "send operation" only when this exact value is
  -- set for the transaction, so API roles cannot forge one.
  op_token        text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  updated_at      timestamptz not null default now()
);
insert into public.send_settings (id, sending_enabled, test_mode, test_recipient)
values (true, false, true, 'sponsorshipdesk.group5@gmail.com')
on conflict (id) do update set sending_enabled = false, test_mode = true, test_recipient = 'sponsorshipdesk.group5@gmail.com',
  op_token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), updated_at = now();
alter table public.send_settings enable row level security;          -- no policies and no table rights
revoke all on public.send_settings from public, anon, authenticated, service_role;

-- 2. Audit of every desk send attempt.
--    INTENTIONAL READ ACCESS: signed-in members can READ (never write) the attempts of their OWN society (RLS
--    policy below), so the Approvals page can show the Ref, the state and the evidence. Other societies see
--    nothing. anon and service_role have no table rights. Only the SECURITY DEFINER functions write.
create table if not exists public.send_attempts (   -- kept by a rollback (audit history)
  attempt_id          uuid primary key,
  draft_id            uuid not null,          -- no FK this way round: the audit survives a later draft deletion
  society_id          uuid not null,
  lead_id             uuid,
  requested_by        uuid,                   -- the signed-in member who pressed Send
  approved_by         uuid,
  n8n_execution_id    text not null check (n8n_execution_id ~ '^[0-9]{1,20}$'),
  claimed_at          timestamptz not null default now(),
  subject_sha256      text not null,
  body_sha256         text not null,
  approved_to         text not null,          -- recipient snapshot taken at approval
  intended_to         text not null,          -- the lead's address at claim time (must equal approved_to)
  actual_to           text not null,          -- where it really goes (the desk address in test mode)
  cc                  text,
  reply_to            text not null,
  test_mode           boolean not null,
  outcome             text not null default 'sending' check (outcome in ('sending', 'sent', 'not_sent', 'unknown')),
  outcome_at          timestamptz,
  failure_category    text check (failure_category in ('mail_login_failed', 'recipient_refused', 'message_refused',
                                                       'could_not_connect', 'stopped_before_sending',
                                                       'smtp_outcome_unknown', 'sent_evidence_incomplete',
                                                       'not_sent_evidence_incomplete', 'evidence_contradictory',
                                                       'execution_ended_unrecorded')),
  smtp_reply_code     integer check (smtp_reply_code between 200 and 599),
  smtp_message_id     text check (length(smtp_message_id) <= 300 and smtp_message_id ~ '^<[^<>[:space:]]+@[^<>[:space:]]+>$'),
  smtp_accepted       text[] check (cardinality(smtp_accepted) <= 10),   -- addresses the mail server accepted
  smtp_rejected       text[] check (cardinality(smtp_rejected) <= 10),   -- addresses it rejected
  smtp_accepted_actual boolean,               -- actual_to was among the accepted
  cc_accepted         boolean,                -- the CC was accepted (null: no CC)
  late_result         boolean not null default false,
  duplicate_risk      boolean not null default false,
  marked_unknown_by   uuid,
  marked_unknown_at   timestamptz,
  n8n_terminal_status text check (n8n_terminal_status in ('success', 'error', 'crashed', 'canceled')),
  resolved_by         uuid,
  resolved_at         timestamptz,
  resolution          text check (resolution in ('sent', 'not_sent')),
  resolution_evidence text check (resolution_evidence in ('approver_found_in_sent_folder', 'owner_n8n_to_accepted',
                                                          'owner_no_acceptance_and_approver_not_in_sent_folder')),
  resolution_owner_evidence uuid,             -- the send_owner_evidence row the resolution relied on
  approver_sent_folder text check (approver_sent_folder in ('found', 'not_found', 'not_checked')),
  constraint send_attempts_test_mode_no_cc check (not test_mode or cc is null)
);
create index if not exists send_attempts_draft_idx on public.send_attempts (draft_id);
create index if not exists send_attempts_society_idx on public.send_attempts (society_id, claimed_at desc);
alter table public.send_attempts enable row level security;
drop policy if exists "members read own send attempts" on public.send_attempts;
create policy "members read own send attempts" on public.send_attempts for select to authenticated
  using (public.is_member(society_id));
revoke all on public.send_attempts from public, anon, authenticated, service_role;
grant select on public.send_attempts to authenticated;              -- rows limited by the policy above

-- 2a. Owner evidence (append-only): what the owner saw in the ACTUAL n8n execution of an attempt and in its SMTP
--     node. Members of the society can read it (same intentional read access as above).
create table if not exists public.send_owner_evidence (
  id                  uuid primary key default gen_random_uuid(),
  attempt_id          uuid not null references public.send_attempts (attempt_id) on delete restrict,
  draft_id            uuid not null,
  society_id          uuid not null,
  recorded_by         uuid not null,
  recorded_at         timestamptz not null default now(),
  n8n_execution_id    text not null check (n8n_execution_id ~ '^[0-9]{1,20}$'),
  n8n_terminal_status text not null check (n8n_terminal_status in ('success', 'error', 'crashed', 'canceled')),
  smtp_result         text not null check (smtp_result in ('to_accepted', 'no_recipient_accepted', 'smtp_not_reached',
                                                           'to_rejected_copy_accepted', 'unclear'))
);
create index if not exists send_owner_evidence_attempt_idx on public.send_owner_evidence (attempt_id, recorded_at desc);
alter table public.send_owner_evidence enable row level security;
drop policy if exists "members read own owner evidence" on public.send_owner_evidence;
create policy "members read own owner evidence" on public.send_owner_evidence for select to authenticated
  using (public.is_member(society_id));
revoke all on public.send_owner_evidence from public, anon, authenticated, service_role;
grant select on public.send_owner_evidence to authenticated;

-- 2b. Audit of manual "Mark as sent" (WhatsApp, or an email sent from the person's own app when test mode is off).
create table if not exists public.manual_send_marks (   -- kept by a rollback (audit history)
  id             uuid primary key default gen_random_uuid(),
  draft_id       uuid not null,
  society_id     uuid not null,
  lead_id        uuid,
  marked_by      uuid not null,
  marked_at      timestamptz not null default now(),
  channel        text not null check (channel in ('email', 'whatsapp')),
  recipient      text,
  subject_sha256 text,
  body_sha256    text not null
);
create index if not exists manual_send_marks_society_idx on public.manual_send_marks (society_id, marked_at desc);
alter table public.manual_send_marks enable row level security;
drop policy if exists "members read own manual marks" on public.manual_send_marks;
create policy "members read own manual marks" on public.manual_send_marks for select to authenticated
  using (public.is_member(society_id));
revoke all on public.manual_send_marks from public, anon, authenticated, service_role;
grant select on public.manual_send_marks to authenticated;

-- 3. Draft columns: two lock states, the attempt that holds the lock (FK), the approved recipient snapshot.
do $$ begin
  execute format('alter table public.drafts drop constraint %I', (select status_check_name from public.p08_install_info));
end $$;
alter table public.drafts add constraint drafts_status_check
  check (status in ('pending', 'approved', 'rejected', 'sent', 'sending', 'send_unknown'));
alter table public.drafts add column send_attempt_id uuid references public.send_attempts (attempt_id) on delete restrict;
alter table public.drafts add constraint drafts_send_lock_check
  check ((status in ('sending', 'send_unknown')) = (send_attempt_id is not null));
alter table public.drafts add column approved_to_email text check (length(approved_to_email) <= 200);

-- 4. Draft rules for every API role and ordinary SQL, also for cascaded deletes. (The database owner is trusted:
--    they can disable triggers. See the trust boundary at the top.)
create or replace function public.guard_draft_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  via_send boolean := coalesce(coalesce(current_setting('app.send_op', true), '') <> ''
            and current_setting('app.send_op', true) = (select s.op_token from public.send_settings s where s.id), false);   -- never NULL
  tmp public.drafts;
  lead_email text;
begin
  if tg_op = 'DELETE' then
    if old.status in ('sending', 'send_unknown') then
      raise exception 'This email is being sent or waiting for a check, so it can''t be deleted yet.';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if coalesce(new.status, 'pending') <> 'pending' then
      raise exception 'A new draft must start as waiting for approval.';
    end if;
    if new.approved_by is not null or new.approved_at is not null or new.approved_to_email is not null
       or new.sent_at is not null or new.sent_to is not null or new.sent_via is not null or new.send_attempt_id is not null then
      raise exception 'That field can''t be changed here.';
    end if;
    return new;
  end if;

  -- UPDATE through the send functions or mark_draft_sent_manually: they did their own checks.
  if via_send then
    return new;
  end if;

  -- Housekeeping by a foreign key (a user account was deleted): only approved_by / created_by may become empty.
  if pg_trigger_depth() > 1 then
    tmp := new; tmp.approved_by := old.approved_by; tmp.created_by := old.created_by;
    if tmp is not distinct from old and (new.approved_by is null or new.approved_by is not distinct from old.approved_by)
       and (new.created_by is null or new.created_by is not distinct from old.created_by) then
      return new;
    end if;
  end if;

  if old.status in ('sending', 'send_unknown') then
    raise exception 'This email is being sent or waiting for a check. Reload the page.';
  end if;
  if new.status in ('sending', 'send_unknown') or new.send_attempt_id is distinct from old.send_attempt_id then
    raise exception 'That field can''t be changed here.';
  end if;
  if new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
     or new.approved_to_email is distinct from old.approved_to_email
     or new.sent_at is distinct from old.sent_at or new.sent_to is distinct from old.sent_to
     or new.sent_via is distinct from old.sent_via then
    raise exception 'That field can''t be changed here.';
  end if;
  if old.status = 'sent' and new.status is distinct from old.status then
    raise exception 'A sent draft cannot be reopened.';
  end if;
  if new.status = 'sent' and old.status <> 'sent' then
    raise exception 'Use "Mark as sent" to record a sent email.';
  end if;

  -- Editing an approved draft (text, recipient, company or channel) sends it back for approval.
  if old.status = 'approved' and new.status = 'approved'
     and (new.body is distinct from old.body or new.subject is distinct from old.subject
          or new.to_email is distinct from old.to_email or new.lead_id is distinct from old.lead_id
          or new.channel is distinct from old.channel or new.society_id is distinct from old.society_id) then
    new.status := 'pending';
    new.approved_by := null; new.approved_at := null; new.approved_to_email := null;
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status in ('approved', 'rejected') and not public.is_approver(new.society_id) then
      raise exception 'Only the president or an approver can approve or reject drafts.';
    end if;
    if new.status = 'approved' then
      new.approved_by := auth.uid();
      new.approved_at := now();
      -- Recipient snapshot (email drafts): the address on the draft, else the company's address now.
      if coalesce(new.channel, 'email') = 'email' and new.subject is not null then
        select l.contact_email into lead_email from public.leads l where l.id = new.lead_id and l.society_id = new.society_id;
        new.approved_to_email := nullif(lower(trim(coalesce(new.to_email, lead_email, ''))), '');
      else
        new.approved_to_email := null;
      end if;
    else
      new.approved_by := null; new.approved_at := null; new.approved_to_email := null;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_draft_status on public.drafts;
create trigger trg_draft_status
before insert or update or delete on public.drafts
for each row execute function public.guard_draft_status();

-- Helper used by the send functions: clean an address list (lower case, plain addresses, at most 10).
create or replace function public.p08_clean_addresses(p text[]) returns text[]
language sql immutable set search_path = public as $$
  select case when p is null then null else coalesce(array(
    select distinct lower(trim(x)) from unnest(p) x
     where lower(trim(x)) ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[a-z]{2,}$' limit 10), '{}'::text[]) end;
$$;

-- 5. n8n: claim. Always returns exactly one row; ok = false with a reason code when refused (nothing locked then).
create or replace function public.claim_draft_send(
  p_draft uuid, p_society uuid, p_attempt uuid, p_requested_by uuid,
  p_n8n_execution text, p_n8n_test_mode boolean, p_reply_to text)
returns table (ok boolean, reason text, attempt_id uuid, lead_id uuid, subject text, body text,
               intended_to text, actual_to text, cc text, society_name text, ref text)
language plpgsql volatile security definer set search_path = public as $$
declare
  s public.send_settings; d public.drafts; l record; soc record;
  email_re text := '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$';
  v_actual text; v_cc text; v_lead_email text;
begin
  select * into s from public.send_settings where id;
  if not found or not s.sending_enabled then return query select false, 'sending_paused'::text, null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if p_n8n_test_mode is distinct from s.test_mode then return query select false, 'test_mode_mismatch', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  -- Every attempt must name its n8n execution, so the owner can always find it (no lock without one).
  if p_n8n_execution is null or p_n8n_execution !~ '^[0-9]{1,20}$' or p_attempt is null then
    return query select false, 'missing_execution_id', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  -- LOCK ORDER: draft row first (claims for the same draft queue here)
  select * into d from public.drafts where id = p_draft and society_id = p_society for update;
  if not found then return query select false, 'not_found', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status = 'sent' then return query select false, 'already_sent', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status in ('sending', 'send_unknown') then return query select false, 'already_sending', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status <> 'approved' then return query select false, 'not_approved', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.subject is null or coalesce(d.channel, 'email') <> 'email' then return query select false, 'not_email', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if exists (select 1 from public.send_attempts x where x.attempt_id = p_attempt) then
    return query select false, 'attempt_id_reused', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if p_requested_by is null or not exists (select 1 from public.members m where m.society_id = p_society and m.user_id = p_requested_by) then
    return query select false, 'not_member', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.approved_by is null or not exists (select 1 from public.members m where m.society_id = p_society
                                           and m.user_id = d.approved_by and m.role in ('president', 'approver')) then
    return query select false, 'approval_no_longer_valid', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.approved_to_email is null or d.approved_to_email !~* email_re then
    return query select false, 'no_approved_recipient', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  select ld.id, ld.contact_email into l from public.leads ld where ld.id = d.lead_id and ld.society_id = p_society;
  v_lead_email := lower(trim(coalesce(l.contact_email, '')));
  if l.id is null or v_lead_email !~* email_re then
    return query select false, 'no_valid_recipient', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if v_lead_email <> d.approved_to_email
     or (d.to_email is not null and lower(trim(d.to_email)) <> d.approved_to_email) then
    return query select false, 'recipient_changed_since_approval', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if p_reply_to is null or p_reply_to !~* ('^[^[:space:]@+]+\+l-' || d.lead_id::text || '@[^[:space:]@]+$') then
    return query select false, 'bad_reply_to', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  select so.id, so.name, so.contact_email into soc from public.societies so where so.id = p_society;
  if soc.id is null then return query select false, 'not_found', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if s.test_mode then
    v_actual := lower(s.test_recipient); v_cc := null;               -- test mode: desk address only, never a CC
  else
    v_actual := d.approved_to_email;                                 -- the approved snapshot, never the lead's address
    v_cc := case when coalesce(soc.contact_email, '') ~* email_re and lower(trim(soc.contact_email)) <> v_actual
                 then lower(trim(soc.contact_email)) end;
  end if;

  -- The audit row first (the draft's lock references it), then the lock.
  insert into public.send_attempts (attempt_id, draft_id, society_id, lead_id, requested_by, approved_by, n8n_execution_id,
                                    subject_sha256, body_sha256, approved_to, intended_to, actual_to, cc, reply_to, test_mode)
  values (p_attempt, d.id, p_society, d.lead_id, p_requested_by, d.approved_by, p_n8n_execution,
          encode(sha256(convert_to(d.subject, 'UTF8')), 'hex'), encode(sha256(convert_to(d.body, 'UTF8')), 'hex'),
          d.approved_to_email, v_lead_email, v_actual, v_cc, lower(p_reply_to), s.test_mode);
  perform set_config('app.send_op', s.op_token, true);
  update public.drafts set status = 'sending', send_attempt_id = p_attempt where id = p_draft;
  perform set_config('app.send_op', '', true);

  return query select true, 'claimed'::text, p_attempt, d.lead_id, d.subject, d.body, v_lead_email, v_actual, v_cc,
                      soc.name::text, 'SD-' || upper(left(replace(p_attempt::text, '-', ''), 10));
end $$;

-- 6. n8n: finish. p_outcome 'sent' | 'not_sent' | 'unknown'.
--    Returns 'recorded', 'recorded_as_unknown' (the claimed outcome lacked evidence or was contradicted),
--    'recorded_late', 'ignored' or 'unknown_attempt'.
--    sent      needs: SMTP 2xx AND a valid message id AND actual_to among the accepted addresses.
--    not_sent  needs: a definite failure category AND an explicit (non-null) accepted list that is EMPTY AND no
--              message id AND no 2xx code. Only then is the claim released.
--    Anything else is 'unknown' and the draft stays locked for a person.
create or replace function public.finish_draft_send(
  p_attempt uuid, p_outcome text, p_failure text default null, p_smtp_code integer default null,
  p_message_id text default null, p_accepted text[] default null, p_rejected text[] default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts; v_draft uuid; v_acc text[]; v_rej text[];
        v_to_acc boolean; v_cc_acc boolean; v_any_acc boolean; v_positive boolean; v_evidence boolean := false;
        v_downgraded boolean := false; v_token text; v_raw_positive boolean;
begin
  if p_outcome is null or p_outcome not in ('sent', 'not_sent', 'unknown') then raise exception 'Unknown outcome.'; end if;
  -- Finding B fix: judge "any sign the server accepted it" from the RAW values, before any cleaning below,
  -- so a malformed accepted address or message id can never turn a send into 'not_sent' (which allows a retry).
  v_raw_positive := exists (select 1 from unnest(coalesce(p_accepted, '{}'::text[])) x where coalesce(btrim(x), '') <> '')
                    or coalesce(btrim(p_message_id), '') <> ''
                    or coalesce(p_smtp_code between 200 and 299, false);
  -- Never fail on a malformed SMTP detail (that would leave an accepted email unrecorded): drop it instead.
  if p_smtp_code is not null and p_smtp_code not between 200 and 599 then p_smtp_code := null; end if;
  if p_message_id is not null and (length(p_message_id) > 300 or p_message_id !~ '^<[^<>[:space:]]+@[^<>[:space:]]+>$') then p_message_id := null; end if;
  v_acc := public.p08_clean_addresses(p_accepted);
  v_rej := public.p08_clean_addresses(p_rejected);

  -- LOCK ORDER: draft row first, then the attempt row (same as every other P0-8 function)
  select x.draft_id into v_draft from public.send_attempts x where x.attempt_id = p_attempt;
  if not found then return 'unknown_attempt'; end if;
  select * into d from public.drafts where id = v_draft for update;
  select * into a from public.send_attempts where attempt_id = p_attempt for update;

  v_to_acc  := a.actual_to = any (coalesce(v_acc, '{}'));
  v_cc_acc  := case when a.cc is null then null else a.cc = any (coalesce(v_acc, '{}')) end;
  v_any_acc := coalesce(cardinality(v_acc), 0) > 0;
  -- Anything suggesting the server took the message for at least one recipient
  v_positive := v_raw_positive or v_any_acc or p_message_id is not null or coalesce(p_smtp_code between 200 and 299, false);

  if p_outcome = 'sent' then
    v_evidence := coalesce(p_smtp_code between 200 and 299, false) and p_message_id is not null and coalesce(v_to_acc, false);
    if not v_evidence then
      p_outcome := 'unknown'; v_downgraded := true;
      p_failure := case when v_any_acc and not v_to_acc then 'evidence_contradictory' else 'sent_evidence_incomplete' end;
    end if;
  elsif p_outcome = 'not_sent' then
    if coalesce(p_failure, '') not in ('mail_login_failed', 'recipient_refused', 'message_refused', 'could_not_connect', 'stopped_before_sending')
       or v_acc is null or v_positive then
      p_failure := case when v_positive then 'evidence_contradictory' else 'not_sent_evidence_incomplete' end;
      p_outcome := 'unknown'; v_downgraded := true;
    end if;
  else
    p_failure := case when p_failure in ('smtp_outcome_unknown', 'sent_evidence_incomplete', 'execution_ended_unrecorded')
                      then p_failure else 'smtp_outcome_unknown' end;
  end if;

  select op_token into v_token from public.send_settings where id;
  perform set_config('app.send_op', v_token, true);
  if a.outcome = 'sending' then
    update public.send_attempts set outcome = p_outcome, outcome_at = now(),
           failure_category = case when p_outcome in ('not_sent', 'unknown') then p_failure end,
           smtp_reply_code = p_smtp_code, smtp_message_id = p_message_id, smtp_accepted = v_acc, smtp_rejected = v_rej,
           smtp_accepted_actual = v_to_acc, cc_accepted = v_cc_acc
     where attempt_id = p_attempt;
    if d.id is not null and d.send_attempt_id = p_attempt then
      if p_outcome = 'sent' then
        update public.drafts set status = 'sent', send_attempt_id = null, sent_at = now(), sent_via = 'desk', sent_to = a.actual_to where id = d.id;
      elsif p_outcome = 'not_sent' then
        update public.drafts set status = 'approved', send_attempt_id = null where id = d.id;
      else
        update public.drafts set status = 'send_unknown' where id = d.id;
      end if;
    end if;
    perform set_config('app.send_op', '', true);
    return case when v_downgraded then 'recorded_as_unknown' else 'recorded' end;
  end if;

  -- A late result for an attempt already settled or moved to 'unknown': only full positive evidence of 'sent' counts.
  if p_outcome = 'sent' and a.outcome in ('unknown', 'not_sent') then
    update public.send_attempts set outcome = 'sent', outcome_at = now(), late_result = true,
           smtp_reply_code = p_smtp_code, smtp_message_id = p_message_id, smtp_accepted = v_acc, smtp_rejected = v_rej,
           smtp_accepted_actual = true, cc_accepted = v_cc_acc,
           duplicate_risk = (d.id is not null and d.send_attempt_id is not null and d.send_attempt_id <> p_attempt)
                            or (d.id is not null and d.status = 'sent' and (a.outcome = 'not_sent' or a.resolution = 'not_sent'))
     where attempt_id = p_attempt;
    if d.id is not null and (d.send_attempt_id = p_attempt or (d.status = 'approved' and d.send_attempt_id is null)) then
      update public.drafts set status = 'sent', send_attempt_id = null, sent_at = coalesce(sent_at, now()),
             sent_via = 'desk', sent_to = a.actual_to where id = d.id;
    end if;
    perform set_config('app.send_op', '', true);
    return 'recorded_late';
  end if;
  perform set_config('app.send_op', '', true);
  return 'ignored';
end $$;

-- Shared checks for the human functions: lock the draft (first), then its attempt, and check they belong together.
-- Raises (nothing changed, draft stays locked) when anything is missing or inconsistent.
create or replace function public.p08_locked_pair(p_draft uuid, out d public.drafts, out a public.send_attempts)
language plpgsql volatile security definer set search_path = public as $$
begin
  select * into d from public.drafts where id = p_draft for update;                       -- LOCK ORDER: draft first
  if not found then raise exception 'That draft is no longer here. Reload the page.'; end if;
  if d.status not in ('sending', 'send_unknown') or d.send_attempt_id is null then
    raise exception 'This email is not being sent or waiting for a check. Reload the page.'; end if;
  select * into a from public.send_attempts where attempt_id = d.send_attempt_id for update;
  if not found then raise exception 'The send record for this email is missing, so it stays locked. Tell the owner.'; end if;
  if a.draft_id <> d.id or a.society_id <> d.society_id then
    raise exception 'The send record does not match this email, so it stays locked. Tell the owner.'; end if;
  if not exists (select 1 from public.societies s where s.id = d.society_id) then
    raise exception 'The society for this email is missing, so it stays locked. Tell the owner.'; end if;
end $$;

-- 7. Owner: an attempt whose n8n run has ENDED without recording a result goes to the check list.
--    Owner only, quoting the attempt's n8n execution id and its terminal status, only after 10 minutes.
--    This never releases the draft: it only moves it to 'send_unknown', where evidence is needed.
create or replace function public.mark_send_unknown(p_draft uuid, p_n8n_execution text, p_n8n_final_status text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts; v_token text; pr record;
begin
  if not public.is_admin() then raise exception 'Only the owner can do this.'; end if;
  if p_n8n_final_status is null or p_n8n_final_status not in ('success', 'error', 'crashed', 'canceled') then
    raise exception 'Give the final status shown in n8n (success, error, crashed or canceled).';
  end if;
  select * into pr from public.p08_locked_pair(p_draft); d := pr.d; a := pr.a;
  if d.status <> 'sending' or a.outcome <> 'sending' then raise exception 'This email is not in the sending state.'; end if;
  if p_n8n_execution is null or a.n8n_execution_id is distinct from p_n8n_execution then
    raise exception 'That is not the n8n execution of this attempt.'; end if;
  if a.claimed_at > now() - interval '10 minutes' then raise exception 'Too early: wait 10 minutes after the attempt started.'; end if;
  select op_token into v_token from public.send_settings where id;
  perform set_config('app.send_op', v_token, true);
  update public.send_attempts set outcome = 'unknown', outcome_at = now(), failure_category = 'execution_ended_unrecorded',
         marked_unknown_by = auth.uid(), marked_unknown_at = now(), n8n_terminal_status = p_n8n_final_status
   where attempt_id = a.attempt_id;
  update public.drafts set status = 'send_unknown' where id = d.id;
  perform set_config('app.send_op', '', true);
  return 'send_unknown';
end $$;

-- 7b. Owner: record what the ACTUAL n8n execution of this attempt and its SMTP node show. Append-only (a new row
--     each time; the latest counts). Works for every 'send_unknown' draft, however it got there.
create or replace function public.record_owner_send_evidence(p_draft uuid, p_n8n_execution text,
                                                             p_n8n_terminal_status text, p_smtp_result text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts; pr record;
begin
  if not public.is_admin() then raise exception 'Only the owner can do this.'; end if;
  if p_n8n_terminal_status is null or p_n8n_terminal_status not in ('success', 'error', 'crashed', 'canceled') then
    raise exception 'Give the final status shown in n8n (success, error, crashed or canceled).'; end if;
  if p_smtp_result is null or p_smtp_result not in ('to_accepted', 'no_recipient_accepted', 'smtp_not_reached',
                                                    'to_rejected_copy_accepted', 'unclear') then
    raise exception 'Say what the n8n "Send from desk Gmail" step shows.'; end if;
  select * into pr from public.p08_locked_pair(p_draft); d := pr.d; a := pr.a;
  if d.status <> 'send_unknown' or a.outcome <> 'unknown' or a.resolution is not null then
    raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  if p_n8n_execution is null or a.n8n_execution_id is distinct from p_n8n_execution then
    raise exception 'That is not the n8n execution of this attempt.'; end if;
  -- The owner's reading must not contradict what the mail server itself reported for this attempt.
  if p_smtp_result in ('no_recipient_accepted', 'smtp_not_reached')
     and (coalesce(cardinality(a.smtp_accepted), 0) > 0 or a.smtp_message_id is not null or a.smtp_reply_code between 200 and 299) then
    raise exception 'That contradicts the mail server reply recorded for this attempt. Check the run again.'; end if;
  if p_smtp_result = 'to_rejected_copy_accepted' and a.smtp_accepted_actual is true then
    raise exception 'That contradicts the mail server reply recorded for this attempt. Check the run again.'; end if;
  insert into public.send_owner_evidence (attempt_id, draft_id, society_id, recorded_by, n8n_execution_id, n8n_terminal_status, smtp_result)
  values (a.attempt_id, d.id, d.society_id, auth.uid(), p_n8n_execution, p_n8n_terminal_status, p_smtp_result);
  return 'recorded';
end $$;

-- 8. Approvers: settle an uncertain attempt. Only from 'send_unknown' (never from 'sending').
--    p_sent_folder: what THIS approver found when searching the desk Gmail Sent folder for the Ref:
--    'found', 'not_found' or 'not_checked'. No client-supplied evidence string is accepted as proof on its own:
--      sent     = approver found it in the Sent folder, OR the latest owner evidence says the To address was accepted
--      not sent = latest owner evidence shows no acceptance by the To address (stored, consistent with the attempt)
--                 AND the approver confirms 'not_found'. Otherwise the draft stays locked.
create or replace function public.resolve_uncertain_send(p_draft uuid, p_was_sent boolean, p_sent_folder text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare d public.drafts; a public.send_attempts; ev public.send_owner_evidence; v_evidence text; v_token text; pr record;
begin
  select * into d from public.drafts where id = p_draft;
  if not found or not public.is_approver(d.society_id) then raise exception 'Only the president or an approver can do this.'; end if;
  select * into pr from public.p08_locked_pair(p_draft); d := pr.d; a := pr.a;   -- locks draft then attempt; two approvers queue here
  if d.status <> 'send_unknown' or a.outcome <> 'unknown' or a.resolution is not null then
    raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  if p_was_sent is null then raise exception 'Say whether it was sent.'; end if;
  if p_sent_folder is null or p_sent_folder not in ('found', 'not_found', 'not_checked') then
    raise exception 'Say what you found in the desk Gmail Sent folder.'; end if;
  select * into ev from public.send_owner_evidence e where e.attempt_id = a.attempt_id order by e.recorded_at desc, e.id limit 1;

  if p_was_sent then
    if p_sent_folder = 'found' then v_evidence := 'approver_found_in_sent_folder';
    elsif ev.smtp_result = 'to_accepted' then v_evidence := 'owner_n8n_to_accepted';
    else raise exception 'To mark it as sent, find it in the desk Sent folder, or ask the owner to record the n8n result.';
    end if;
  else
    if p_sent_folder is distinct from 'not_found' then
      raise exception 'Search the desk Gmail Sent folder for the Ref yourself first. Only if it is not there can it be released.'; end if;
    if ev.id is null then
      raise exception 'The owner must first record what the n8n run shows for this attempt.'; end if;
    if ev.smtp_result not in ('no_recipient_accepted', 'smtp_not_reached', 'to_rejected_copy_accepted') then
      raise exception 'The owner''s n8n evidence does not show that the email was refused, so it stays locked.'; end if;
    if a.smtp_accepted_actual is true
       or (ev.smtp_result <> 'to_rejected_copy_accepted'
           and (coalesce(cardinality(a.smtp_accepted), 0) > 0 or a.smtp_message_id is not null or a.smtp_reply_code between 200 and 299)) then
      raise exception 'The mail server reply recorded for this attempt shows it may have been accepted, so it stays locked.'; end if;
    v_evidence := 'owner_no_acceptance_and_approver_not_in_sent_folder';
  end if;

  select op_token into v_token from public.send_settings where id;
  perform set_config('app.send_op', v_token, true);
  update public.send_attempts set resolution = case when p_was_sent then 'sent' else 'not_sent' end,
         resolution_evidence = v_evidence, resolution_owner_evidence = ev.id, approver_sent_folder = p_sent_folder,
         resolved_by = auth.uid(), resolved_at = now()
   where attempt_id = a.attempt_id;
  if p_was_sent then
    update public.drafts set status = 'sent', send_attempt_id = null, sent_at = coalesce(sent_at, now()),
           sent_via = 'desk', sent_to = a.actual_to where id = d.id;
  else
    update public.drafts set status = 'approved', send_attempt_id = null where id = d.id;
  end if;
  perform set_config('app.send_op', '', true);
  return case when p_was_sent then 'sent' else 'not_sent' end;
end $$;

-- 9. Website: manual "Mark as sent". Any member of the society, approved drafts only, audited.
--    EMAIL: refused while test mode is on (only the desk Gmail may receive test email, and only through Send);
--    needs the approved recipient snapshot (no fallback to the company's current address).
create or replace function public.mark_draft_sent_manually(p_draft uuid)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare d public.drafts; l record; v_channel text; v_to text; v_token text; v_test boolean;
begin
  select * into d from public.drafts where id = p_draft for update;
  if not found or auth.uid() is null or not public.is_member(d.society_id) then raise exception 'That draft is no longer here. Reload the page.'; end if;
  if d.status in ('sending', 'send_unknown') then raise exception 'This email is being sent or waiting for a check. Reload the page.'; end if;
  if d.status = 'sent' then return 'already_sent'; end if;
  if d.status <> 'approved' then raise exception 'Only approved drafts can be sent.'; end if;
  v_channel := case when d.subject is null or d.channel = 'whatsapp' then 'whatsapp' else 'email' end;
  select test_mode, op_token into v_test, v_token from public.send_settings where id;
  if v_channel = 'email' then
    if coalesce(v_test, true) then
      raise exception 'Test mode is on: emails can only go to the desk inbox, using "Send email". Nothing was marked.'; end if;
    if d.approved_to_email is null then
      raise exception 'This email was approved before the address check was added. Approve it again first.'; end if;
    v_to := d.approved_to_email;
  else
    select ld.contact_phone into l from public.leads ld where ld.id = d.lead_id and ld.society_id = d.society_id;
    v_to := coalesce(d.to_phone, l.contact_phone);
  end if;
  perform set_config('app.send_op', v_token, true);
  update public.drafts set status = 'sent', sent_at = now(), sent_via = case when v_channel = 'whatsapp' then 'whatsapp' else 'manual' end,
         sent_to = left(v_to, 200) where id = d.id;
  perform set_config('app.send_op', '', true);
  insert into public.manual_send_marks (draft_id, society_id, lead_id, marked_by, channel, recipient, subject_sha256, body_sha256)
  values (d.id, d.society_id, d.lead_id, auth.uid(), v_channel, left(v_to, 200),
          case when d.subject is not null then encode(sha256(convert_to(d.subject, 'UTF8')), 'hex') end,
          encode(sha256(convert_to(d.body, 'UTF8')), 'hex'));
  return 'sent';
end $$;

-- 10. Website: is sending on, and is it test mode? (no addresses, no secret)
create or replace function public.get_send_status()
returns table (sending_enabled boolean, test_mode boolean)
language sql stable security definer set search_path = public as $$
  select s.sending_enabled, s.test_mode from public.send_settings s where s.id and auth.uid() is not null;
$$;

-- 11. Function privileges. Supabase grants EXECUTE on new functions to anon, authenticated and service_role by
--     default, so every grant is set explicitly here and checked in the safety net.
revoke execute on function public.p08_clean_addresses(text[]) from public, anon, authenticated, service_role;
revoke execute on function public.p08_locked_pair(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.guard_draft_status() from public, anon, authenticated, service_role;
revoke execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) from public, anon, authenticated, service_role;
revoke execute on function public.finish_draft_send(uuid, text, text, integer, text, text[], text[]) from public, anon, authenticated, service_role;
revoke execute on function public.mark_send_unknown(uuid, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.record_owner_send_evidence(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.resolve_uncertain_send(uuid, boolean, text) from public, anon, authenticated, service_role;
revoke execute on function public.mark_draft_sent_manually(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.get_send_status() from public, anon, authenticated, service_role;
grant execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) to service_role;   -- workflow 7
grant execute on function public.finish_draft_send(uuid, text, text, integer, text, text[], text[]) to service_role;
grant execute on function public.mark_send_unknown(uuid, text, text) to authenticated;          -- checks is_admin() inside
grant execute on function public.record_owner_send_evidence(uuid, text, text, text) to authenticated;   -- checks is_admin()
grant execute on function public.resolve_uncertain_send(uuid, boolean, text) to authenticated;  -- checks is_approver()
grant execute on function public.mark_draft_sent_manually(uuid) to authenticated;               -- checks is_member()
grant execute on function public.get_send_status() to authenticated;

-- Row triggers do not run for TRUNCATE, so take it away from the API roles on the tables that hold or cascade to drafts.
revoke truncate on public.drafts, public.leads, public.societies from anon, authenticated, service_role;

-- 12. Safety net: stop (and undo everything above) if anything is not as intended.
do $$
declare bad text := ''; r text; f text; t text;
  fns text[] := array['public.claim_draft_send(uuid,uuid,uuid,uuid,text,boolean,text)',
                      'public.finish_draft_send(uuid,text,text,integer,text,text[],text[])',
                      'public.mark_send_unknown(uuid,text,text)', 'public.record_owner_send_evidence(uuid,text,text,text)',
                      'public.resolve_uncertain_send(uuid,boolean,text)', 'public.mark_draft_sent_manually(uuid)',
                      'public.get_send_status()', 'public.guard_draft_status()', 'public.p08_clean_addresses(text[])',
                      'public.p08_locked_pair(uuid)'];
  -- expected EXECUTE: role -> functions allowed
  svc_ok text[] := array['public.claim_draft_send(uuid,uuid,uuid,uuid,text,boolean,text)', 'public.finish_draft_send(uuid,text,text,integer,text,text[],text[])'];
  auth_ok text[] := array['public.mark_send_unknown(uuid,text,text)', 'public.record_owner_send_evidence(uuid,text,text,text)',
                          'public.resolve_uncertain_send(uuid,boolean,text)', 'public.mark_draft_sent_manually(uuid)', 'public.get_send_status()'];
begin
  if (select sending_enabled from public.send_settings) then bad := bad || ' sending is enabled;'; end if;
  if not (select test_mode from public.send_settings) then bad := bad || ' test mode is off;'; end if;
  foreach f in array fns loop
    if has_function_privilege('anon', f, 'execute') then bad := bad || ' anon can run ' || f || ';'; end if;
    if has_function_privilege('authenticated', f, 'execute') <> (f = any (auth_ok)) then bad := bad || ' authenticated execute wrong on ' || f || ';'; end if;
    if has_function_privilege('service_role', f, 'execute') <> (f = any (svc_ok)) then bad := bad || ' service_role execute wrong on ' || f || ';'; end if;
  end loop;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    foreach t in array array['public.send_settings', 'public.send_attempts', 'public.send_owner_evidence', 'public.manual_send_marks', 'public.p08_install_info'] loop
      if has_table_privilege(r, t, 'insert,update,delete,truncate,references,trigger') then bad := bad || ' ' || r || ' can write ' || t || ';'; end if;
      if has_table_privilege(r, t, 'select') <> (r = 'authenticated' and t in ('public.send_attempts', 'public.send_owner_evidence', 'public.manual_send_marks')) then
        bad := bad || ' ' || r || ' select wrong on ' || t || ';'; end if;
    end loop;
    if has_table_privilege(r, 'public.drafts', 'truncate') or has_table_privilege(r, 'public.leads', 'truncate')
       or has_table_privilege(r, 'public.societies', 'truncate') then bad := bad || ' ' || r || ' can truncate;'; end if;
  end loop;
  if exists (select 1 from public.drafts where status in ('sending', 'send_unknown')) then bad := bad || ' locked drafts already exist?;'; end if;
  if (select count(*) from pg_constraint c where c.conrelid = 'public.drafts'::regclass and c.contype = 'c'
        and (select attnum from pg_attribute where attrelid = 'public.drafts'::regclass and attname = 'status') = any (c.conkey)) <> 2 then
    bad := bad || ' drafts.status should have exactly the status check and the lock check;'; end if;
  if (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_draft_status' and tgrelid = 'public.drafts'::regclass)
     not ilike '%BEFORE INSERT OR DELETE OR UPDATE%' then bad := bad || ' trigger not installed for insert/update/delete;'; end if;
  if bad <> '' then raise exception 'P0-8 stopped, nothing was changed:%', bad; end if;
end $$;

notify pgrst, 'reload schema';
commit;
