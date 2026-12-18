-- 18 Dec 2026: attach a deck PDF to an email draft (workflow 7 sends it as a real attachment).
--
-- What it does (additive; drafts without an attachment behave exactly as before):
--   * drafts.attachment_path: the storage path of one PDF the society has saved (uploaded_files), chosen by a member.
--   * drafts.approved_attachment: the snapshot taken at approval, like approved_to_email. Workflow 7 attaches
--     only this snapshot, so a PDF changed after approval is never sent unseen.
--   * Choosing, changing or removing the PDF on an approved draft sends it back for approval.
--   * A path must belong to the same society, end in .pdf and be listed in uploaded_files for that society,
--     because workflow 7 downloads it with the service role (which skips storage rules).
-- The approval rules are patched in place from their live definition, and every replaced snippet must occur
-- the expected number of times, or the whole script stops and nothing changes.
-- Undo: see the end of this file.
begin;

alter table public.drafts add column if not exists attachment_path text;
alter table public.drafts add column if not exists approved_attachment text;
alter table public.drafts drop constraint if exists drafts_attachment_path_check;
alter table public.drafts add constraint drafts_attachment_path_check
  check (attachment_path is null or (split_part(attachment_path, '/', 1) = society_id::text and lower(attachment_path) like '%.pdf'));

create or replace function public.check_draft_attachment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.attachment_path is not null and (tg_op = 'INSERT' or new.attachment_path is distinct from old.attachment_path) then
    if coalesce(new.channel, 'email') <> 'email' then
      raise exception 'Only emails can carry a PDF. WhatsApp messages can''t.';
    end if;
    if not exists (select 1 from public.uploaded_files f
                   where f.society_id = new.society_id and f.storage_path = new.attachment_path
                     and lower(f.file_name) like '%.pdf') then
      raise exception 'That PDF isn''t one of this society''s saved files.';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.check_draft_attachment() from public, anon, authenticated, service_role;
drop trigger if exists trg_draft_attachment_check on public.drafts;
create trigger trg_draft_attachment_check before insert or update of attachment_path on public.drafts
  for each row execute function public.check_draft_attachment();

create table if not exists public.sd_function_backup (name text not null, def text not null, saved_at timestamptz not null default now());
revoke all on public.sd_function_backup from public, anon, authenticated, service_role;
insert into public.sd_function_backup (name, def) values ('guard_draft_status', pg_get_functiondef('public.guard_draft_status'::regproc));

do $$
declare g text; n int;
  s_insert  text := 'new.approved_extra_to is not null';
  s_protect text := 'or new.approved_extra_to is distinct from old.approved_extra_to';
  s_edit    text := 'or new.extra_to is distinct from old.extra_to';
  s_reset   text := 'new.approved_extra_to := null;';
  s_snap    text := 'where lower(btrim(x)) <> coalesce(new.approved_to_email, '''')), ''{}''::text[]);';
begin
  g := pg_get_functiondef('public.guard_draft_status'::regproc);
  if position('approved_attachment' in g) > 0 then raise exception 'guard: already patched'; end if;

  n := (length(g) - length(replace(g, s_insert, ''))) / length(s_insert);
  if n <> 1 then raise exception 'guard: insert snippet found % times', n; end if;
  g := replace(g, s_insert, s_insert || ' or new.approved_attachment is not null');

  n := (length(g) - length(replace(g, s_protect, ''))) / length(s_protect);
  if n <> 1 then raise exception 'guard: protected snippet found % times', n; end if;
  g := replace(g, s_protect, s_protect || ' or new.approved_attachment is distinct from old.approved_attachment');

  n := (length(g) - length(replace(g, s_edit, ''))) / length(s_edit);
  if n <> 1 then raise exception 'guard: edit snippet found % times', n; end if;
  g := replace(g, s_edit, s_edit || ' or new.attachment_path is distinct from old.attachment_path');

  n := (length(g) - length(replace(g, s_reset, ''))) / length(s_reset);
  if n <> 3 then raise exception 'guard: reset snippet found % times', n; end if;
  g := replace(g, s_reset, s_reset || ' new.approved_attachment := null;');

  n := (length(g) - length(replace(g, s_snap, ''))) / length(s_snap);
  if n <> 1 then raise exception 'guard: snapshot snippet found % times', n; end if;
  g := replace(g, s_snap, s_snap || '
        new.approved_attachment := new.attachment_path;');

  execute g;
end $$;
revoke execute on function public.guard_draft_status() from public, anon, authenticated, service_role;

commit;
-- Check (expect 2 rows): select column_name from information_schema.columns where table_name = 'drafts' and column_name like '%attachment%';
-- Undo (drafts keep their text; the PDF choice is dropped):
--   do $u$ begin execute (select def from public.sd_function_backup where name = 'guard_draft_status' order by saved_at desc limit 1); end $u$;
--   drop trigger if exists trg_draft_attachment_check on public.drafts; drop function if exists public.check_draft_attachment();
--   alter table public.drafts drop column attachment_path, drop column approved_attachment;
