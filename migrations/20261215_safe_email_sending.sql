-- P0-8 safe email sending, version 2 (11 Dec). FOR REVIEW. Do not run until waleed approves.
-- Repo copy (when approved): migrations/20261215_safe_email_sending.sql
--
-- Design: atomic CLAIM -> SEND -> FINISH -> HUMAN RECONCILIATION if uncertain. Nothing is ever unlocked by a timer.
--
--  * The lock lives in drafts.status ('sending', 'send_unknown'), so even the OLD workflow 7 (which only sends
--    'approved' drafts) cannot send a locked draft after a rollback.
--  * claim_draft_send() checks everything and takes the lock in one transaction under a row lock: only one claim
--    can ever win. It also fixes the subject, body and recipients of that attempt (hashes kept for audit).
--  * The DATABASE decides the recipients: in test mode the only possible recipient is the configured desk address,
--    with no CC. n8n's TEST_MODE must agree with the database's test_mode or the claim is refused (two locks).
--  * finish_draft_send() records the outcome: 'sent' (with the SMTP message id and reply code), 'not_sent' (only
--    for failures where the mail server did not accept the message) or 'unknown'. A late 'sent' is always recorded.
--  * An uncertain attempt becomes 'send_unknown' only when workflow 7 itself reports it, or when the owner confirms
--    the n8n execution has ended (mark_send_unknown). An approver then settles it with named evidence
--    (resolve_uncertain_send). Settling "not sent" requires evidence that the message was not accepted.
--  * Sending has a database kill switch (send_settings.sending_enabled), OFF after this migration.
--  * Locked drafts cannot be inserted, edited, deleted (directly or by deleting their lead/society) by anyone.
--  * send_attempts is an audit log: website users can read their own society's rows; nobody can write it except
--    through these functions. No email content and no raw error text are stored.

begin;

-- 1. Settings: kill switch and the database's own test-mode lock (one row)
create table if not exists public.send_settings (
  id              boolean primary key default true check (id),
  sending_enabled boolean not null default false,
  test_mode       boolean not null default true,
  test_recipient  text not null check (test_recipient ~* '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'),
  updated_at      timestamptz not null default now()
);
-- Secret that only the send functions can read. The draft rules accept a "send operation" only when this exact
-- value is set for the transaction, so the flag cannot be forged even by someone able to set session settings.
alter table public.send_settings add column if not exists op_token text not null
  default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
insert into public.send_settings (id, sending_enabled, test_mode, test_recipient)
values (true, false, true, 'sponsorshipdesk.group5@gmail.com')
on conflict (id) do update set sending_enabled = false, test_mode = true, updated_at = now();
alter table public.send_settings enable row level security;          -- no policies: website roles see nothing
revoke all on public.send_settings from public, anon, authenticated;

-- 2. Audit log of every send attempt
create table if not exists public.send_attempts (
  attempt_id          uuid primary key,
  draft_id            uuid not null,          -- no foreign key on purpose: the audit survives a later draft deletion
  society_id          uuid not null,
  lead_id             uuid,
  requested_by        uuid,                   -- the signed-in member who pressed Send (checked by workflow 7)
  approved_by         uuid,
  n8n_execution_id    text check (n8n_execution_id ~ '^[0-9]{1,20}$'),
  claimed_at          timestamptz not null default now(),
  subject_sha256      text not null,
  body_sha256         text not null,
  intended_to         text not null,          -- the sponsor address the approver saw
  actual_to           text not null,          -- where it really goes (the desk address in test mode)
  cc                  text,
  reply_to            text,
  test_mode           boolean not null,
  outcome             text not null default 'sending' check (outcome in ('sending', 'sent', 'not_sent', 'unknown')),
  outcome_at          timestamptz,
  failure_category    text check (failure_category in ('mail_login_failed', 'recipient_refused', 'message_refused',
                                                       'could_not_connect', 'stopped_before_sending',
                                                       'smtp_outcome_unknown', 'execution_ended_unrecorded')),
  smtp_reply_code     integer check (smtp_reply_code between 200 and 599),
  smtp_message_id     text check (length(smtp_message_id) <= 300 and smtp_message_id ~ '^<[^<>[:space:]]+>$'),
  late_result         boolean not null default false,   -- a result arrived after the attempt had been settled
  duplicate_risk      boolean not null default false,   -- a late 'sent' arrived after someone allowed a new send
  marked_unknown_by   uuid,
  marked_unknown_at   timestamptz,
  resolved_by         uuid,
  resolved_at         timestamptz,
  resolution          text check (resolution in ('sent', 'not_sent')),
  resolution_evidence text check (resolution_evidence in ('found_in_desk_sent_folder', 'n8n_shows_accepted',
                                                          'n8n_shows_not_accepted_and_not_in_sent_folder'))
);
create index if not exists send_attempts_draft_idx on public.send_attempts (draft_id);
create index if not exists send_attempts_society_idx on public.send_attempts (society_id, claimed_at desc);
alter table public.send_attempts enable row level security;
drop policy if exists "members read own send attempts" on public.send_attempts;
create policy "members read own send attempts" on public.send_attempts for select to authenticated
  using (public.is_member(society_id));
revoke all on public.send_attempts from public, anon, authenticated;
grant select on public.send_attempts to authenticated;
grant all on public.send_attempts, public.send_settings to service_role;

-- 3. Draft statuses: add the two lock states (drops whichever check constraint lists the old statuses)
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
alter table public.drafts add column if not exists send_attempt_id uuid;
alter table public.drafts drop constraint if exists drafts_send_lock_check;
alter table public.drafts add constraint drafts_send_lock_check
  check ((status in ('sending', 'send_unknown')) = (send_attempt_id is not null) or status = 'sent');

-- 4. Draft rules: today's rules + the send lock. The lock check runs for EVERY role (website, n8n, owner),
--    and also for deletes caused by deleting a lead or a society.
create or replace function public.guard_draft_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare via_send boolean := coalesce(coalesce(current_setting('app.send_op', true), '') <> ''
          and current_setting('app.send_op', true) = (select op_token from public.send_settings), false);   -- never NULL
begin
  if tg_op = 'DELETE' then
    if old.status in ('sending', 'send_unknown') then
      raise exception 'This email is being sent or waiting for a check, so it can''t be deleted yet.';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if not via_send and (new.status in ('sending', 'send_unknown') or new.send_attempt_id is not null) then
      raise exception 'That field can''t be changed here.';
    end if;
    return new;
  end if;

  -- UPDATE
  if not via_send then
    if old.status in ('sending', 'send_unknown') then
      raise exception 'This email is being sent or waiting for a check. Reload the page.';
    end if;
    if new.status in ('sending', 'send_unknown') or new.send_attempt_id is distinct from old.send_attempt_id then
      raise exception 'That field can''t be changed here.';
    end if;
  end if;

  if auth.uid() is null or via_send then
    return new;
  end if;

  -- Editing an approved draft sends it back for approval.
  if old.status = 'approved' and new.status = 'approved'
     and (new.body is distinct from old.body or new.subject is distinct from old.subject
          or new.to_email is distinct from old.to_email or new.lead_id is distinct from old.lead_id
          or new.channel is distinct from old.channel) then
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

drop trigger if exists trg_draft_status on public.drafts;
create trigger trg_draft_status
before insert or update or delete on public.drafts
for each row execute function public.guard_draft_status();

-- 5. n8n: claim. Always returns exactly one row; ok = false with a reason code when refused.
create or replace function public.claim_draft_send(
  p_draft uuid, p_society uuid, p_attempt uuid, p_requested_by uuid,
  p_n8n_execution text, p_n8n_test_mode boolean, p_reply_to text)
returns table (ok boolean, reason text, attempt_id uuid, lead_id uuid, subject text, body text,
               intended_to text, actual_to text, cc text, society_name text, ref text)
language plpgsql volatile security definer set search_path = public as $$
declare
  s public.send_settings; d public.drafts; l record; soc record;
  email_re text := '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$';
  v_actual text; v_cc text;
begin
  select * into s from public.send_settings where id;
  if not found or not s.sending_enabled then return query select false, 'sending_paused'::text, null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if p_n8n_test_mode is distinct from s.test_mode then return query select false, 'test_mode_mismatch', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  select * into d from public.drafts where id = p_draft and society_id = p_society for update;   -- row lock: claims queue here
  if not found then return query select false, 'not_found', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status = 'sent' then return query select false, 'already_sent', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status in ('sending', 'send_unknown') then return query select false, 'already_sending', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.status <> 'approved' then return query select false, 'not_approved', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.subject is null or coalesce(d.channel, 'email') <> 'email' then return query select false, 'not_email', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if not exists (select 1 from public.members m where m.society_id = p_society and m.user_id = p_requested_by) then
    return query select false, 'not_member', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.approved_by is null or not exists (select 1 from public.members m where m.society_id = p_society
                                           and m.user_id = d.approved_by and m.role in ('president', 'approver')) then
    return query select false, 'approval_no_longer_valid', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  select ld.id, ld.contact_email into l from public.leads ld where ld.id = d.lead_id and ld.society_id = p_society;
  if not found or coalesce(l.contact_email, '') !~* email_re then
    return query select false, 'no_valid_recipient', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if d.to_email is not null and lower(trim(d.to_email)) <> lower(trim(l.contact_email)) then
    return query select false, 'recipient_changed_since_approval', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;
  if p_reply_to is null or p_reply_to !~* ('^[^[:space:]@+]+\+l-' || d.lead_id::text || '@[^[:space:]@]+$') then
    return query select false, 'bad_reply_to', null::uuid, null::uuid, null::text, null::text, null::text, null::text, null::text, null::text, null::text; return; end if;

  select so.name, so.contact_email into soc from public.societies so where so.id = p_society;
  if s.test_mode then
    v_actual := s.test_recipient; v_cc := null;                     -- test mode: desk address only, never a CC
  else
    v_actual := l.contact_email;
    v_cc := case when coalesce(soc.contact_email, '') ~* email_re and lower(soc.contact_email) <> lower(v_actual)
                 then soc.contact_email end;
  end if;

  perform set_config('app.send_op', (select op_token from public.send_settings), true);
  update public.drafts set status = 'sending', send_attempt_id = p_attempt where id = p_draft;
  perform set_config('app.send_op', '', true);

  insert into public.send_attempts (attempt_id, draft_id, society_id, lead_id, requested_by, approved_by, n8n_execution_id,
                                    subject_sha256, body_sha256, intended_to, actual_to, cc, reply_to, test_mode)
  values (p_attempt, d.id, p_society, d.lead_id, p_requested_by, d.approved_by, p_n8n_execution,
          encode(sha256(convert_to(d.subject, 'UTF8')), 'hex'), encode(sha256(convert_to(d.body, 'UTF8')), 'hex'),
          l.contact_email, v_actual, v_cc, p_reply_to, s.test_mode);

  return query select true, 'claimed'::text, p_attempt, d.lead_id, d.subject, d.body, l.contact_email::text, v_actual, v_cc,
                      soc.name::text, 'SD-' || upper(left(replace(p_attempt::text, '-', ''), 10));
end $$;

-- 6. n8n: finish. p_outcome 'sent' | 'not_sent' | 'unknown'. Returns what was recorded.
create or replace function public.finish_draft_send(
  p_attempt uuid, p_outcome text, p_failure text default null, p_smtp_code integer default null, p_message_id text default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts;
begin
  if p_outcome not in ('sent', 'not_sent', 'unknown') then raise exception 'Unknown outcome.'; end if;
  -- 'stopped_before_sending': workflow 7 stopped itself after the claim and before the Send node ran.
  if p_outcome = 'not_sent' and coalesce(p_failure, '') not in ('mail_login_failed', 'recipient_refused', 'message_refused',
                                                                'could_not_connect', 'stopped_before_sending') then
    raise exception 'not_sent needs a definite failure category.';
  end if;
  -- Never fail on a malformed SMTP detail (that would leave an accepted email unrecorded): drop it instead.
  if p_smtp_code is not null and p_smtp_code not between 200 and 599 then p_smtp_code := null; end if;
  if p_message_id is not null and (length(p_message_id) > 300 or p_message_id !~ '^<[^<>[:space:]]+>$') then p_message_id := null; end if;
  if p_outcome = 'unknown' and p_failure is not null and p_failure not in ('smtp_outcome_unknown', 'execution_ended_unrecorded') then
    p_failure := 'smtp_outcome_unknown';
  end if;
  select * into a from public.send_attempts where attempt_id = p_attempt for update;
  if not found then return 'unknown_attempt'; end if;
  select * into d from public.drafts where id = a.draft_id for update;

  perform set_config('app.send_op', (select op_token from public.send_settings), true);
  if a.outcome = 'sending' then
    update public.send_attempts set outcome = p_outcome, outcome_at = now(),
           failure_category = case when p_outcome = 'not_sent' then p_failure
                                   when p_outcome = 'unknown' then coalesce(p_failure, 'smtp_outcome_unknown') end,
           smtp_reply_code = p_smtp_code, smtp_message_id = p_message_id
     where attempt_id = p_attempt;
    if found and d.send_attempt_id = p_attempt then
      if p_outcome = 'sent' then
        update public.drafts set status = 'sent', send_attempt_id = null, sent_at = now(), sent_via = 'desk', sent_to = a.actual_to where id = d.id;
      elsif p_outcome = 'not_sent' then
        update public.drafts set status = 'approved', send_attempt_id = null where id = d.id;
      else
        update public.drafts set status = 'send_unknown' where id = d.id;
      end if;
    end if;
    perform set_config('app.send_op', '', true);
    return 'recorded';
  end if;

  -- A late result for an attempt that was already settled or moved to 'unknown'.
  if p_outcome = 'sent' and a.outcome in ('unknown', 'not_sent') then
    update public.send_attempts set outcome = 'sent', outcome_at = now(), late_result = true,
           smtp_reply_code = coalesce(p_smtp_code, smtp_reply_code), smtp_message_id = coalesce(p_message_id, smtp_message_id),
           -- duplicate risk: a newer attempt holds the draft, or the draft was later sent again after this
           -- attempt had been judged "not sent".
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

-- 7. Owner: an attempt whose n8n execution has ENDED without recording a result goes to the approvers' check list.
--    The owner must quote that attempt's n8n execution id and its final status from n8n. Time alone is not enough,
--    but the attempt must also be older than workflow 7's execution timeout (set to 120 s) plus a margin.
create or replace function public.mark_send_unknown(p_draft uuid, p_n8n_execution text, p_n8n_final_status text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare a public.send_attempts; d public.drafts;
begin
  if not public.is_admin() then raise exception 'Only the owner can do this.'; end if;
  if p_n8n_final_status not in ('success', 'error', 'crashed', 'canceled') then
    raise exception 'Give the final status shown in n8n (success, error, crashed or canceled).';
  end if;
  select * into d from public.drafts where id = p_draft for update;
  if not found or d.status <> 'sending' then raise exception 'This email is not in the sending state.'; end if;
  select * into a from public.send_attempts where attempt_id = d.send_attempt_id for update;
  if a.n8n_execution_id is distinct from p_n8n_execution then raise exception 'That is not the n8n execution of this attempt.'; end if;
  if a.claimed_at > now() - interval '10 minutes' then raise exception 'Too early: wait 10 minutes after the attempt started.'; end if;
  perform set_config('app.send_op', (select op_token from public.send_settings), true);
  update public.send_attempts set outcome = 'unknown', outcome_at = now(), failure_category = 'execution_ended_unrecorded',
         marked_unknown_by = auth.uid(), marked_unknown_at = now() where attempt_id = a.attempt_id;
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
  select * into d from public.drafts where id = p_draft for update;          -- two approvers at once: one waits here
  if not found or not public.is_approver(d.society_id) then raise exception 'Only the president or an approver can do this.'; end if;
  if d.status <> 'send_unknown' then raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  select * into a from public.send_attempts where attempt_id = d.send_attempt_id for update;
  if a.outcome <> 'unknown' then raise exception 'This email is not waiting for a check. Reload the page.'; end if;
  if p_was_sent and p_evidence not in ('found_in_desk_sent_folder', 'n8n_shows_accepted') then
    raise exception 'Say how you know it was sent.';
  end if;
  if not p_was_sent and p_evidence is distinct from 'n8n_shows_not_accepted_and_not_in_sent_folder' then
    raise exception 'Only allow a new send after checking n8n and the desk Sent folder.';
  end if;
  perform set_config('app.send_op', (select op_token from public.send_settings), true);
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

-- 9. Website: is sending on, and is it test mode? (no addresses returned)
create or replace function public.get_send_status()
returns table (sending_enabled boolean, test_mode boolean)
language sql stable security definer set search_path = public as $$
  select s.sending_enabled, s.test_mode from public.send_settings s where s.id and auth.uid() is not null;
$$;

revoke execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) from public, anon, authenticated;
revoke execute on function public.finish_draft_send(uuid, text, text, integer, text) from public, anon, authenticated;
grant  execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) to service_role;
grant  execute on function public.finish_draft_send(uuid, text, text, integer, text) to service_role;
revoke execute on function public.mark_send_unknown(uuid, text, text) from public, anon;
revoke execute on function public.resolve_uncertain_send(uuid, boolean, text) from public, anon;
revoke execute on function public.get_send_status() from public, anon;
grant  execute on function public.mark_send_unknown(uuid, text, text) to authenticated;
grant  execute on function public.resolve_uncertain_send(uuid, boolean, text) to authenticated;
grant  execute on function public.get_send_status() to authenticated;

-- Supabase's default grants include TRUNCATE for website roles. The API never offers it, but TRUNCATE skips
-- row triggers, so take it away from the tables that hold or cascade to drafts.
revoke truncate on public.drafts, public.leads, public.societies from anon, authenticated;

-- 10. Safety net
do $$
declare bad text := '';
begin
  if (select sending_enabled from public.send_settings) then bad := bad || ' sending is enabled;'; end if;
  if not (select test_mode from public.send_settings) then bad := bad || ' test mode is off;'; end if;
  if has_function_privilege('authenticated', 'public.claim_draft_send(uuid,uuid,uuid,uuid,text,boolean,text)', 'execute')
     or has_function_privilege('anon', 'public.claim_draft_send(uuid,uuid,uuid,uuid,text,boolean,text)', 'execute') then bad := bad || ' claim callable by website roles;'; end if;
  if has_function_privilege('authenticated', 'public.finish_draft_send(uuid,text,text,integer,text)', 'execute') then bad := bad || ' finish callable by website roles;'; end if;
  if has_table_privilege('authenticated', 'public.send_attempts', 'insert,update,delete')
     or has_table_privilege('authenticated', 'public.send_settings', 'select,insert,update,delete') then bad := bad || ' website roles can write the audit or settings;'; end if;
  if exists (select 1 from public.drafts where status in ('sending', 'send_unknown')) then bad := bad || ' locked drafts already exist?;'; end if;
  if has_table_privilege('authenticated', 'public.drafts', 'truncate') or has_table_privilege('anon', 'public.drafts', 'truncate') then bad := bad || ' website roles can truncate drafts;'; end if;
  if bad <> '' then raise exception 'P0-8 stopped, nothing was changed:%', bad; end if;
end $$;

notify pgrst, 'reload schema';
commit;
