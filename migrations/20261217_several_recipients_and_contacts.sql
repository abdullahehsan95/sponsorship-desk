-- 15 Dec 2026 (night before the demo), user's choice on the decision card: "Several To addresses per email".
-- Also fixes: an email addressed to a saved company contact (not the main one) was always refused at send time
-- with recipient_changed_since_approval, because the claim only accepted the company's main address.
--
-- What it does (additive; existing drafts and sends behave as before):
--   * drafts.extra_to: up to 5 more To addresses, typed by a member. drafts.approved_extra_to: the snapshot taken at
--     approval (like approved_to_email). Changing extra_to on an approved draft sends it back for approval.
--   * send_attempts.intended_extra_to / actual_extra_to: what the claim locked. In test mode actual_extra_to is
--     always NULL (only the test recipient receives anything); the test email lists the intended addresses.
--   * claim_draft_send accepts an approved address that is the main contact OR a saved contact of that company.
--   * send_attempt_extras(attempt) for workflow 7 (service_role only).
-- Functions are patched in place from their live definition (pg_get_functiondef + replace), and every replaced
-- snippet must occur the expected number of times, or the whole script stops and nothing changes.
-- Undo: see the end of this file.
begin;

create or replace function public.sd_all_emails(p text[]) returns boolean
language sql immutable set search_path = public as $$
  select coalesce(bool_and(x ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+\.[a-z]{2,}$' and x = lower(btrim(x))), true) from unnest(p) x;
$$;
revoke execute on function public.sd_all_emails(text[]) from public, anon, authenticated, service_role;
grant execute on function public.sd_all_emails(text[]) to authenticated, service_role;

alter table public.drafts add column if not exists extra_to text[];
alter table public.drafts add column if not exists approved_extra_to text[];
alter table public.drafts drop constraint if exists drafts_extra_to_check;
alter table public.drafts add constraint drafts_extra_to_check
  check (extra_to is null or (cardinality(extra_to) between 1 and 5 and public.sd_all_emails(extra_to)));
alter table public.send_attempts add column if not exists intended_extra_to text[];
alter table public.send_attempts add column if not exists actual_extra_to text[];
alter table public.send_attempts drop constraint if exists send_attempts_test_mode_no_extra;
alter table public.send_attempts add constraint send_attempts_test_mode_no_extra check (not test_mode or actual_extra_to is null);

-- The live definitions before this patch, so an undo restores exactly what ran (owner only).
create table if not exists public.sd_function_backup (name text not null, def text not null, saved_at timestamptz not null default now());
revoke all on public.sd_function_backup from public, anon, authenticated, service_role;
insert into public.sd_function_backup (name, def) values
  ('guard_draft_status', pg_get_functiondef('public.guard_draft_status'::regproc)),
  ('claim_draft_send', pg_get_functiondef('public.claim_draft_send'::regproc));

do $$
declare f text; g text;
begin
  -- Draft rules: protect the new snapshot, take it at approval, reset it with the other approval fields.
  f := pg_get_functiondef('public.guard_draft_status'::regproc);
  g := f;
  if (length(g) - length(replace(g, 'new.approved_to_email is not null', ''))) / length('new.approved_to_email is not null') <> 1 then raise exception 'guard: insert snippet'; end if;
  g := replace(g, 'new.approved_to_email is not null', 'new.approved_to_email is not null or new.approved_extra_to is not null');
  if (length(g) - length(replace(g, 'or new.approved_to_email is distinct from old.approved_to_email', ''))) / length('or new.approved_to_email is distinct from old.approved_to_email') <> 1 then raise exception 'guard: protected snippet'; end if;
  g := replace(g, 'or new.approved_to_email is distinct from old.approved_to_email', 'or new.approved_to_email is distinct from old.approved_to_email or new.approved_extra_to is distinct from old.approved_extra_to');
  if (length(g) - length(replace(g, 'or new.to_email is distinct from old.to_email', ''))) / length('or new.to_email is distinct from old.to_email') <> 1 then raise exception 'guard: edit snippet'; end if;
  g := replace(g, 'or new.to_email is distinct from old.to_email', 'or new.to_email is distinct from old.to_email or new.extra_to is distinct from old.extra_to');
  if position('new.approved_to_email := null;' in g) = 0 then raise exception 'guard: reset snippet'; end if;
  g := replace(g, 'new.approved_to_email := null;', 'new.approved_to_email := null; new.approved_extra_to := null;');
  if (length(g) - length(replace(g, 'new.approved_to_email := nullif(lower(trim(coalesce(new.to_email, lead_email, ''''))), '''');', ''))) / length('new.approved_to_email := nullif(lower(trim(coalesce(new.to_email, lead_email, ''''))), '''');') <> 1 then raise exception 'guard: snapshot snippet'; end if;
  g := replace(g, 'new.approved_to_email := nullif(lower(trim(coalesce(new.to_email, lead_email, ''''))), '''');',
    'new.approved_to_email := nullif(lower(trim(coalesce(new.to_email, lead_email, ''''))), '''');
        new.approved_extra_to := nullif(array(select distinct lower(btrim(x)) from unnest(coalesce(new.extra_to, ''{}''::text[])) x
                                              where lower(btrim(x)) <> coalesce(new.approved_to_email, '''')), ''{}''::text[]);');
  execute g;

  -- Claim: any saved contact of the company may be the approved address; lock the extra To addresses.
  f := pg_get_functiondef('public.claim_draft_send'::regproc);
  g := f;
  if (length(g) - length(replace(g, 'v_actual text; v_cc text; v_lead_email text;', ''))) / length('v_actual text; v_cc text; v_lead_email text;') <> 1 then raise exception 'claim: declare snippet'; end if;
  g := replace(g, 'v_actual text; v_cc text; v_lead_email text;', 'v_actual text; v_cc text; v_lead_email text; v_extra text[]; v_intended_extra text[];');
  if (length(g) - length(replace(g, 'if v_lead_email <> d.approved_to_email', ''))) / length('if v_lead_email <> d.approved_to_email') <> 1 then raise exception 'claim: recipient snippet'; end if;
  g := replace(g, 'if v_lead_email <> d.approved_to_email',
    'if (v_lead_email <> d.approved_to_email and not exists (select 1 from public.lead_contacts lc where lc.lead_id = d.lead_id
          and lc.society_id = p_society and lower(btrim(lc.email)) = d.approved_to_email))');
  if (length(g) - length(replace(g, 'insert into public.send_attempts (', ''))) / length('insert into public.send_attempts (') <> 1 then raise exception 'claim: insert snippet'; end if;
  g := replace(g, 'insert into public.send_attempts (',
    'v_lead_email := d.approved_to_email;   -- the checked recipient (the main contact or a saved contact): returned as intended_to
  v_intended_extra := nullif(array(select x from unnest(coalesce(d.approved_extra_to, ''{}''::text[])) x
                                where x <> d.approved_to_email and x <> coalesce(v_cc, '''') limit 5), ''{}''::text[]);
  v_extra := case when s.test_mode then null else v_intended_extra end;
  insert into public.send_attempts (');
  if (length(g) - length(replace(g, 'reply_to, test_mode)', ''))) / length('reply_to, test_mode)') <> 1 then raise exception 'claim: columns snippet'; end if;
  g := replace(g, 'reply_to, test_mode)', 'reply_to, test_mode, intended_extra_to, actual_extra_to)');
  if (length(g) - length(replace(g, 'lower(p_reply_to), s.test_mode)', ''))) / length('lower(p_reply_to), s.test_mode)') <> 1 then raise exception 'claim: values snippet'; end if;
  g := replace(g, 'lower(p_reply_to), s.test_mode)', 'lower(p_reply_to), s.test_mode, v_intended_extra, v_extra)');
  execute g;
end $$;

-- For workflow 7: the extra To addresses this attempt locked (intended = approved; actual = NULL in test mode).
create or replace function public.send_attempt_extras(p_attempt uuid)
returns table (intended_extra_to text[], actual_extra_to text[], test_mode boolean)
language sql stable security definer set search_path = public as $$
  select a.intended_extra_to, a.actual_extra_to, a.test_mode from public.send_attempts a where a.attempt_id = p_attempt;
$$;
revoke execute on function public.send_attempt_extras(uuid) from public, anon, authenticated, service_role;
grant execute on function public.send_attempt_extras(uuid) to service_role;
-- The patched functions keep their privileges (create or replace keeps grants), restated here:
revoke execute on function public.guard_draft_status() from public, anon, authenticated, service_role;
revoke execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_draft_send(uuid, uuid, uuid, uuid, text, boolean, text) to service_role;

commit;
-- Check (expect 2 rows): select column_name from information_schema.columns where table_name = 'drafts' and column_name like '%extra_to';
-- Undo (drafts keep their text; extra addresses are dropped):
--   do $u$ begin execute (select def from public.sd_function_backup where name = 'claim_draft_send' order by saved_at limit 1);
--                execute (select def from public.sd_function_backup where name = 'guard_draft_status' order by saved_at limit 1); end $u$;
--   then
--   alter table public.drafts drop column extra_to, drop column approved_extra_to;
--   alter table public.send_attempts drop column intended_extra_to, drop column actual_extra_to;
--   drop function public.send_attempt_extras(uuid); drop function public.sd_all_emails(text[]);
