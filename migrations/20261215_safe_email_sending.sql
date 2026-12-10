-- P0-8 safe email sending, version 3 (11 Dec). FOR REVIEW. NOT APPROVED FOR PRODUCTION. Do not run.
-- Repo copy on the unmerged branch: migrations/20261215_safe_email_sending.sql
--
-- Design: atomic CLAIM -> SEND -> FINISH -> HUMAN RECONCILIATION if uncertain. Nothing is ever unlocked by a timer.
-- Changes from v2 (waleed's review, 11 Dec 3:13 AM):
--   1. One lock order everywhere: the DRAFT row first, then the ATTEMPT row.
--   2. finish_draft_send records 'sent' only with positive evidence: SMTP 2xx, the actual recipient among the
--      accepted addresses, and a valid message id. Otherwise it records 'unknown' (sent_evidence_incomplete).
--   3. No direct table rights for ANY API role (anon, authenticated, service_role) on send_settings,
--      send_attempts, manual_send_marks or p08_install_info. Only the SECURITY DEFINER functions touch them.
--   4. Draft trigger: new drafts must start as 'pending' with no approval/sent fields; approved_by, approved_at,
--      approved_to_email, sent_at, sent_to, sent_via, send_attempt_id can't be set directly by anyone (website,
--      n8n service role, SQL editor). 'sent' only through the send functions or mark_draft_sent_manually()
--      (member of the society, audited in manual_send_marks).
--   5. Recipient snapshot: approving an email draft stores approved_to_email. The claim requires it, compares it
--      with the lead's current address and the draft's to_email, and records To / CC / Reply-To. Test mode: desk
--      address only, no CC (enforced by a table check too). BCC is never used.
--   6. mark_send_unknown stores the n8n terminal status the owner saw.
--   7. The pre-P0-8 definitions (draft rules function, trigger, status check) are saved in p08_install_info so the
--      rollback restores them exactly.

begin;

-- 0. Refuse to run twice, and save the current definitions for the rollback
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'drafts' and column_name = 'send_attempt_id') then
    raise exception 'P0-8 stopped: it is already installed (drafts.send_attempt_id exists). Nothing was changed.';
  end if;
end $$;

create table public.p08_install_info (
  id                  boolean primary key default true check (id),
  installed_at        timestamptz not null default now(),
  guard_functiondef   text not null,     -- pg_get_functiondef(guard_draft_status) before P0-8
  guard_md5           text not null,     -- md5 of the above (compare with row I of the inspection output)
  trigger_def         text not null,     -- pg_get_triggerdef(trg_draft_status) before P0-8
  status_check_name   text not null,
  status_check_def    text not null      -- pg_get_constraintdef of the drafts status check before P0-8
);
insert into public.p08_install_info (guard_functiondef, guard_md5, trigger_def, status_check_name, status_check_def)
select pg_get_functiondef('public.guard_draft_status()'::regprocedure),
       md5(pg_get_functiondef('public.guard_draft_status()'::regprocedure)),
       (select pg_get_triggerdef(t.oid) from pg_trigger t where t.tgname = 'trg_draft_status' and t.tgrelid = 'public.drafts'::regclass),
       c.conname, pg_get_constraintdef(c.oid)
from pg_constraint c
where c.conrelid = 'public.drafts'::regclass and c.contype = 'c'
  and pg_get_constraintdef(c.oid) ilike '%pending%' and pg_get_constraintdef(c.oid) ilike '%rejected%'
limit 1;
do $$ begin
  if (select count(*) from public.p08_install_info) <> 1 or (select trigger_def from public.p08_install_info) is null then
    raise exception 'P0-8 stopped: could not read the current draft rules, trigger or status check. Nothing was changed.';
  end if;
end $$;
alter table public.p08_install_info enable row level security;
revoke all on public.p08_install_info from public, anon, authenticated, service_role;

-- 1. Settings: kill switch, the database's own test-mode lock, and the secret for the send functions (one row)
create table if not exists public.send_settings (   -- kept by a rollback, reused by a re-install
  id              boolean primary key default true check (id),
  sending_enabled boolean not null default false,
  test_mode       boolean not null default true,
  test_recipient  text not null check (test_recipient ~* '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'),
  -- Only the send functions read this. The draft rules accept a "send operation" only when this exact value
  -- is set for the transaction, so the operation cannot be forged even by someone able to set session settings.
  op_token        text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  updated_at      timestamptz not null default now()
);
insert into public.send_settings (id, sending_enabled, test_mode, test_recipient)
values (true, false, true, 'sponsorshipdesk.group5@gmail.com')
on conflict (id) do update set sending_enabled = false, test_mode = true, test_recipient = 'sponsorshipdesk.group5@gmail.com',
  op_token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), updated_at = now();
alter table public.send_settings enable row level security;          -- no policies, and no table rights below
revoke all on public.send_settings from public, anon, authenticated, service_role;

-- 2. Audit log of every desk send attempt
create table if not exists public.send_attempts (   -- kept by a rollback (audit history)
  attempt_id          uuid primary key,
  draft_id            uuid not null,          -- no foreign key on purpose: the audit survives a later draft deletion
  society_id          uuid not null,
  lead_id             uuid,
  requested_by        uuid,                   -- the signed-in member who pressed Send (checked by workflow 7 and the claim)
  approved_by         uuid,
  n8n_execution_id    text check (n8n_execution_id ~ '^[0-9]{1,20}$'),
  claimed_at          timestamptz not null default now(),
  subject_sha256      text not null,
  body_sha256         text not null,
  approved_to         text not null,          -- the recipient snapshot taken when the draft was approved
  intended_to         text not null,          -- the lead's address at claim time (equal to approved_to, or the claim is refused)
  actual_to           text not null,          -- where it really goes (the desk address in test mode)
  cc                  text,
  reply_to            text not null,
  test_mode           boolean not null,
  outcome             text not null default 'sending' check (outcome in ('sending', 'sent', 'not_sent', 'unknown')),
  outcome_at          timestamptz,
  failure_category    text check (failure_category in ('mail_login_failed', 'recipient_refused', 'message_refused',
                                                       'could_not_connect', 'stopped_before_sending',
                                                       'smtp_outcome_unknown', 'sent_evidence_incomplete',
                                                       'execution_ended_unrecorded')),
  smtp_reply_code     integer check (smtp_reply_code between 200 and 599),
  smtp_message_id     text check (length(smtp_message_id) <= 300 and smtp_message_id ~ '^<[^<>[:space:]]+@[^<>[:space:]]+>$'),
  smtp_accepted_actual boolean,               -- the mail server listed actual_to as accepted
  late_result         boolean not null default false,   -- a result arrived after the attempt had been settled
  duplicate_risk      boolean not null default false,   -- a late 'sent' arrived after someone allowed a new send
  marked_unknown_by   uuid,
  marked_unknown_at   timestamptz,
  n8n_terminal_status text check (n8n_terminal_status in ('success', 'error', 'crashed', 'canceled')),
  resolved_by         uuid,
  resolved_at         timestamptz,
  resolution          text check (resolution in ('sent', 'not_sent')),
  resolution_evidence text check (resolution_evidence in ('found_in_desk_sent_folder', 'n8n_shows_accepted',
                                                          'n8n_shows_not_accepted_and_not_in_sent_folder')),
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

-- 2b. Audit of manual "Mark as sent" (sent from the person's own email app or WhatsApp)
create table if not exists public.manual_send_marks (   -- kept by a rollback (audit history)
  id             uuid primary key default gen_random_uuid(),
  draft_id       uuid not null,
  society_id     uuid not null,
  lead_id        uuid,
  marked_by      uuid not null,
  marked_at      timestamptz not null default now(),
  channel        text not null check (channel in ('email', 'whatsapp')),
  recipient      text,                       -- the approved address or the WhatsApp number shown to the person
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

-- 3. Draft columns: two lock states, the attempt that holds the lock, the approved recipient snapshot
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.drafts'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%pending%' and pg_get_constraintdef(oid) ilike '%rejected%'
  loop
    execute format('alter table public.drafts drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.drafts add constraint drafts_status_check
  check (status in ('pending', 'approved', 'rejected', 'sent', 'sending', 'send_unknown'));
alter table public.drafts add column send_attempt_id uuid;
alter table public.drafts add constraint drafts_send_lock_check
  check ((status in ('sending', 'send_unknown')) = (send_attempt_id is not null) or status = 'sent');
alter table public.drafts add column approved_to_email text check (length(approved_to_email) <= 200);

-- 4. Draft rules for EVERY role (website, n8n service role, SQL editor), also for cascaded deletes.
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

  -- LOCK ORDER: draft row first (claims for the same draft queue here)
  select * into d from public.drafts where id = p_draft and society_id = p_society for update;
  if not found then return query select false, 'not_found', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status = 'sent' then return query select false, 'already_sent', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status in ('sending', 'send_unknown') then return query select false, 'already_sending', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status <> 'approved' then return query select false, 'not_approved', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.subject is null or coalesce(d.channel, 'email') <> 'email' then return query select false, 'not_email', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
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

  select so.name, so.contact_email into soc from public.societies so where so.id = p_society;
  if s.test_mode then
    v_actual := lower(s.test_recipient); v_cc := null;               -- test mode: desk address only, never a CC
  else
    v_actual := d.approved_to_email;
    v_cc := case when coalesce(soc.contact_email, '') ~* email_re and lower(trim(soc.contact_email)) <> v_actual
                 then lower(trim(soc.contact_email)) end;
  end if;

  perform set_config('app.send_op', (select op_token from public.send_settings where id), true);
  update public.drafts set status = 'sending', send_attempt_id = p_attempt where id = p_draft;
  perform set_config('app.send_op', '', true);

  insert into public.send_attempts (attempt_id, draft_id, society_id, lead_id, requested_by, approved_by, n8n_execution_id,
                                    subject_sha256, body_sha256, approved_to, intended_to, actual_to, cc, reply_to, test_mode)
  values (p_attempt, d.id, p_society, d.lead_id, p_requested_by, d.approved_by, p_n8n_execution,
          encode(sha256(convert_to(d.subject, 'UTF8')), 'hex'), encode(sha256(convert_to(d.body, 'UTF8')), 'hex'),
          d.approved_to_email, v_lead_email, v_actual, v_cc, lower(p_reply_to), s.test_mode);

  return query select true, 'claimed'::text, p_attempt, d.lead_id, d.subject, d.body, v_lead_email, v_actual, v_cc,
                      soc.name::text, 'SD-' || upper(left(replace(p_attempt::text, '-', ''), 10));
end $$;

-- 6. n8n: finish. p_outcome 'sent' | 'not_sent' | 'unknown'. Returns 'recorded', 'recorded_as_unknown' (a 'sent' without
--    full evidence), 'recorded_late', 'ignored' or 'unknown_attempt'.
--    'sent' needs positive evidence (2xx, actual_to among p_accepted, valid message id); otherwise -> 'unknown'.
create or replace function public.finish_draft_send(
  p_attempt uuid, p_outcome text, p_failure text default null, p_smtp_code integer default null,
  p_message_id text default null, p_accepted text[] default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts; v_draft uuid; v_evidence boolean := false; v_accepted boolean; v_downgraded boolean := false;
begin
  if p_outcome is null or p_outcome not in ('sent', 'not_sent', 'unknown') then raise exception 'Unknown outcome.'; end if;
  if p_outcome = 'not_sent' and coalesce(p_failure, '') not in ('mail_login_failed', 'recipient_refused', 'message_refused',
                                                                'could_not_connect', 'stopped_before_sending') then
    raise exception 'not_sent needs a definite failure category.';
  end if;
  -- Never fail on a malformed SMTP detail (that would leave an accepted email unrecorded): drop it instead.
  if p_smtp_code is not null and p_smtp_code not between 200 and 599 then p_smtp_code := null; end if;
  if p_message_id is not null and (length(p_message_id) > 300 or p_message_id !~ '^<[^<>[:space:]]+@[^<>[:space:]]+>$') then p_message_id := null; end if;

  -- LOCK ORDER: draft row first, then the attempt row (same as every other P0-8 function)
  select x.draft_id into v_draft from public.send_attempts x where x.attempt_id = p_attempt;
  if not found then return 'unknown_attempt'; end if;
  select * into d from public.drafts where id = v_draft for update;
  select * into a from public.send_attempts where attempt_id = p_attempt for update;

  v_accepted := exists (select 1 from unnest(coalesce(p_accepted, '{}'::text[])) x where lower(trim(x)) = lower(a.actual_to));
  if p_outcome = 'sent' then
    v_evidence := coalesce(p_smtp_code between 200 and 299, false) and p_message_id is not null and coalesce(v_accepted, false);   -- never NULL
    if not v_evidence then
      p_outcome := 'unknown'; p_failure := 'sent_evidence_incomplete'; v_downgraded := true;
    end if;
  elsif p_outcome = 'unknown' then
    p_failure := case when p_failure in ('smtp_outcome_unknown', 'sent_evidence_incomplete', 'execution_ended_unrecorded')
                      then p_failure else 'smtp_outcome_unknown' end;
  end if;

  perform set_config('app.send_op', (select op_token from public.send_settings where id), true);
  if a.outcome = 'sending' then
    update public.send_attempts set outcome = p_outcome, outcome_at = now(),
           failure_category = case when p_outcome in ('not_sent', 'unknown') then p_failure end,
           smtp_reply_code = p_smtp_code, smtp_message_id = p_message_id, smtp_accepted_actual = v_accepted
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
    return case when v_downgraded then 'recorded_as_unknown' else 'recorded' end;   -- workflow 7 tells the website which
  end if;

  -- A late result for an attempt already settled or moved to 'unknown': only positive evidence of 'sent' counts.
  if p_outcome = 'sent' and a.outcome in ('unknown', 'not_sent') then
    update public.send_attempts set outcome = 'sent', outcome_at = now(), late_result = true, smtp_accepted_actual = true,
           smtp_reply_code = p_smtp_code, smtp_message_id = p_message_id,
           -- duplicate risk: a newer attempt holds the draft, or the draft was sent again after this attempt
           -- had been judged "not sent".
           duplicate_risk = (d.id is not null and d.send_attempt_id is not null and d.send_attempt_id <> p_attempt)
                            or (d.id is not null and d.status = 'sent' and (a.outcome = 'not_sent' or a.resolution = 'not_sent'))
     where attempt_id = p_attempt;
    -- Positive evidence it went out: lock the draft as sent unless a newer attempt holds it.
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

-- 7. Owner: an attempt whose n8n run has ENDED without recording a result goes to the approvers' check list.
--    The owner quotes that attempt's n8n run id and the terminal status n8n shows (stored), and only after 10 minutes.
--    This never releases the draft: it only moves it to 'send_unknown', where a person must give evidence.
create or replace function public.mark_send_unknown(p_draft uuid, p_n8n_execution text, p_n8n_final_status text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts;
begin
  if not public.is_admin() then raise exception 'Only the owner can do this.'; end if;
  if p_n8n_final_status is null or p_n8n_final_status not in ('success', 'error', 'crashed', 'canceled') then
    raise exception 'Give the final status shown in n8n (success, error, crashed or canceled).';
  end if;
  select * into d from public.drafts where id = p_draft for update;                       -- LOCK ORDER: draft first
  if not found or d.status <> 'sending' then raise exception 'This email is not in the sending state.'; end if;
  select * into a from public.send_attempts where attempt_id = d.send_attempt_id for update;
  if a.n8n_execution_id is distinct from p_n8n_execution then raise exception 'That is not the n8n execution of this attempt.'; end if;
  if a.claimed_at > now() - interval '10 minutes' then raise exception 'Too early: wait 10 minutes after the attempt started.'; end if;
  perform set_config('app.send_op', (select op_token from public.send_settings where id), true);
  update public.send_attempts set outcome = 'unknown', outcome_at = now(), failure_category = 'execution_ended_unrecorded',
         marked_unknown_by = auth.uid(), marked_unknown_at = now(), n8n_terminal_status = p_n8n_final_status
   where attempt_id = a.attempt_id;
  update public.drafts set status = 'send_unknown' where id = d.id;
  perform set_config('app.send_op', '', true);
  return 'send_unknown';
end $$;

-- 8. Approvers: settle an uncertain attempt with named evidence. Only from 'send_unknown' (never from 'sending').
create or replace function public.resolve_uncertain_send(p_draft uuid, p_was_sent boolean, p_evidence text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare d public.drafts; a public.send_attempts;
begin
  select * into d from public.drafts where id = p_draft for update;          -- LOCK ORDER: draft first; two approvers queue here
  if not found or not public.is_approver(d.society_id) then raise exception 'Only the president or an approver can do this.'; end if;
  if d.status <> 'send_unknown' then raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  select * into a from public.send_attempts where attempt_id = d.send_attempt_id for update;
  if a.outcome <> 'unknown' then raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  if p_was_sent is null then raise exception 'Say whether it was sent.'; end if;
  if p_was_sent and coalesce(p_evidence, '') not in ('found_in_desk_sent_folder', 'n8n_shows_accepted') then
    raise exception 'Say how you know it was sent.';
  end if;
  if p_was_sent and p_evidence = 'n8n_shows_accepted' and not public.is_admin() then
    raise exception 'Only the owner can use the n8n run as evidence.';
  end if;
  if not p_was_sent and p_evidence is distinct from 'n8n_shows_not_accepted_and_not_in_sent_folder' then
    raise exception 'Only allow a new send after checking n8n and the desk Sent folder.';
  end if;
  perform set_config('app.send_op', (select op_token from public.send_settings where id), true);
  update public.send_attempts set resolution = case when p_was_sent then 'sent' else 'not_sent' end,
         resolution_evidence = p_evidence, resolved_by = auth.uid(), resolved_at = now()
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

-- 9. Website: manual "Mark as sent" (the person sent it from their own email app or WhatsApp).
--    Same permission as before P0-8 (any member of the society, approved drafts only), now audited.
create or replace function public.mark_draft_sent_manually(p_draft uuid)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare d public.drafts; l record; v_channel text; v_to text;
begin
  select * into d from public.drafts where id = p_draft for update;
  if not found or auth.uid() is null or not public.is_member(d.society_id) then raise exception 'That draft is no longer here. Reload the page.'; end if;
  if d.status in ('sending', 'send_unknown') then raise exception 'This email is being sent or waiting for a check. Reload the page.'; end if;
  if d.status = 'sent' then return 'already_sent'; end if;
  if d.status <> 'approved' then raise exception 'Only approved drafts can be sent.'; end if;
  select ld.contact_email, ld.contact_phone into l from public.leads ld where ld.id = d.lead_id;
  v_channel := case when d.subject is null or d.channel = 'whatsapp' then 'whatsapp' else 'email' end;
  v_to := case when v_channel = 'whatsapp' then coalesce(d.to_phone, l.contact_phone)
               else coalesce(d.approved_to_email, lower(trim(coalesce(d.to_email, l.contact_email)))) end;
  perform set_config('app.send_op', (select op_token from public.send_settings where id), true);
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

revoke execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) from public, anon, authenticated;
revoke execute on function public.finish_draft_send(uuid, text, text, integer, text, text[]) from public, anon, authenticated;
grant  execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) to service_role;
grant  execute on function public.finish_draft_send(uuid, text, text, integer, text, text[]) to service_role;
revoke execute on function public.mark_send_unknown(uuid, text, text) from public, anon, service_role;
revoke execute on function public.resolve_uncertain_send(uuid, boolean, text) from public, anon, service_role;
revoke execute on function public.mark_draft_sent_manually(uuid) from public, anon, service_role;
revoke execute on function public.get_send_status() from public, anon;
grant  execute on function public.mark_send_unknown(uuid, text, text) to authenticated;
grant  execute on function public.resolve_uncertain_send(uuid, boolean, text) to authenticated;
grant  execute on function public.mark_draft_sent_manually(uuid) to authenticated;
revoke execute on function public.get_send_status() from service_role;
grant  execute on function public.get_send_status() to authenticated;
revoke execute on function public.guard_draft_status() from public, anon, authenticated, service_role;

-- Row triggers do not run for TRUNCATE, so take it away from the API roles on the tables that hold or cascade to drafts.
revoke truncate on public.drafts, public.leads, public.societies from anon, authenticated, service_role;

-- 11. Safety net: stop (and undo everything above) if anything is not as intended
do $$
declare bad text := ''; r text;
begin
  if (select sending_enabled from public.send_settings) then bad := bad || ' sending is enabled;'; end if;
  if not (select test_mode from public.send_settings) then bad := bad || ' test mode is off;'; end if;
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.claim_draft_send(uuid,uuid,uuid,uuid,text,boolean,text)', 'execute')
       or has_function_privilege(r, 'public.finish_draft_send(uuid,text,text,integer,text,text[])', 'execute') then
      bad := bad || ' claim/finish callable by ' || r || ';'; end if;
  end loop;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(r, 'public.send_settings', 'select,insert,update,delete,truncate,references,trigger')
       or has_table_privilege(r, 'public.send_attempts', 'insert,update,delete,truncate,references,trigger')
       or has_table_privilege(r, 'public.manual_send_marks', 'insert,update,delete,truncate,references,trigger')
       or has_table_privilege(r, 'public.p08_install_info', 'select,insert,update,delete,truncate,references,trigger') then
      bad := bad || ' ' || r || ' has direct rights on a P0-8 table;'; end if;
    if has_table_privilege(r, 'public.drafts', 'truncate') then bad := bad || ' ' || r || ' can truncate drafts;'; end if;
  end loop;
  if has_table_privilege('service_role', 'public.send_attempts', 'select') or has_table_privilege('anon', 'public.send_attempts', 'select') then
    bad := bad || ' service_role or anon can read the audit directly;'; end if;
  if exists (select 1 from public.drafts where status in ('sending', 'send_unknown')) then bad := bad || ' locked drafts already exist?;'; end if;
  if (select pg_get_triggerdef(oid) from pg_trigger where tgname = 'trg_draft_status' and tgrelid = 'public.drafts'::regclass)
     not ilike '%BEFORE INSERT OR DELETE OR UPDATE%' then bad := bad || ' trigger not installed for insert/update/delete;'; end if;
  if bad <> '' then raise exception 'P0-8 stopped, nothing was changed:%', bad; end if;
end $$;

notify pgrst, 'reload schema';
commit;
