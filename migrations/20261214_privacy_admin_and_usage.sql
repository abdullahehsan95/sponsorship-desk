-- P0-7 privacy fix, version 2 (prepared 11 Dec; RUN on production by waleed 11 Dec ~1:50 AM PKT, verify 53/53; see CHANGELOG-day3.md).
--
-- 1. society_usage(): the "auth.uid() is null" escape hatch is replaced by an explicit check that the
--    caller is Supabase's service role (n8n). Signed-out visitors also lose the right to call it.
--    Members still get their own society; the admin still gets counts for any society.
-- 2. admin_overview(): signed-out visitors lose the right to call it (it already returned nothing to them).
-- 3. The admin branch is removed from the 11 read policies. Member access is otherwise unchanged.
-- 4. admin_recent_failures(): admin-only list of failed runs with a fixed category instead of the error text.
-- 5. app_admins: confirm no signed-in or signed-out role has any rights on it.
-- One transaction. If anything does not match, the final checks stop it and nothing is changed.

begin;

-- 1. society_usage(): explicit service-role check
create or replace function public.society_usage(sid uuid)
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
    and (public.is_member(sid)                 -- a member of this society
         or public.is_admin()                  -- the owner, counts only
         or auth.role() = 'service_role');     -- n8n with the service key (role comes from the signed JWT)
$$;
revoke execute on function public.society_usage(uuid) from public, anon;
grant  execute on function public.society_usage(uuid) to authenticated, service_role;

-- 2. admin_overview(): no signed-out callers
revoke execute on function public.admin_overview() from public, anon;
grant  execute on function public.admin_overview() to authenticated;

-- 3. Remove the admin branch from every read policy (member access unchanged)
alter policy "read own society"           on public.societies       using (public.is_member(id) or created_by = auth.uid());
alter policy "read own society members"   on public.members         using (public.is_member(society_id));
alter policy "members read events"        on public.events          using (public.is_member(society_id));
alter policy "members read profile"       on public.society_profile using (public.is_member(society_id));
alter policy "members read leads"         on public.leads           using (public.is_member(society_id));
alter policy "members read drafts"        on public.drafts          using (public.is_member(society_id));
alter policy "members read replies"       on public.replies         using (public.is_member(society_id));
alter policy "members read files"         on public.uploaded_files  using (public.is_member(society_id));
alter policy "members read runs"          on public.ai_runs         using (public.is_member(society_id));
alter policy "members read lead contacts" on public.lead_contacts   using (public.is_member(society_id));
alter policy "members read packages"      on public.packages        using (public.is_member(society_id));

-- 4. Failed runs for the admin page: fixed categories, never the stored error text
create or replace function public.admin_recent_failures(n integer default 25)
returns table (workflow text, society_name text, created_at timestamptz, category text)
language sql stable security definer set search_path = public as $$
  select case when r.workflow in ('draft_outreach', 'index_deck', 'classify_reply', 'setup_society',
                                   'ask_deck', 'send_email', 'read_inbox', 'digest') then r.workflow else 'other' end,
         s.name,
         r.created_at,
         case
           when r.error ~* '(sign-?in|jwt|token|not a member|part of this society|permission|unauthori|forbidden|HTTP 40[13])' then 'Sign-in or permission'
           when r.error ~* 'PLAN_LIMIT|plan limit|limit reached|allows [0-9]+'                                                  then 'Plan limit reached'
           when r.error ~* '(time ?out|timed out|ETIMEDOUT|ECONN|socket|network|fetch failed|unreachable)'                       then 'Timeout or network'
           when r.error ~* '(smtp|send ?mail|email could|couldn.t be sent|mark sent)'                                            then 'Email sending'
           when r.error ~* '(model|completion|LLM|JSON|parse|reviewer|prompt)'                                                    then 'AI model or reply format'
           when r.error ~* '(embed|index|pdf|chunk|deck|upload|file)'                                                             then 'Document processing'
           when r.error ~* '(insert|update|save|database|supabase|postgres|HTTP [45][0-9][0-9]|lookup failed)'                   then 'Database or save step'
           when r.error ~* '(bad |invalid|missing|validation|request)'                                                            then 'Invalid request'
           else 'Other'
         end
  from public.ai_runs r
  left join public.societies s on s.id = r.society_id
  where public.is_admin() and r.status = 'failed'
  order by r.created_at desc
  limit least(greatest(coalesce(n, 25), 1), 100);
$$;
revoke execute on function public.admin_recent_failures(integer) from public, anon;
grant  execute on function public.admin_recent_failures(integer) to authenticated;

-- 5. app_admins: no rights for website roles (already the case per schema.sql; repeated so it is certain)
revoke all on public.app_admins from public, anon, authenticated;
alter table public.app_admins enable row level security;

-- Safety net: stop (and undo everything above) if anything is not as intended
do $$
declare bad text := '';
begin
  if exists (select 1 from pg_policies where schemaname in ('public', 'storage')
             and (coalesce(qual, '') ilike '%is_admin%' or coalesce(with_check, '') ilike '%is_admin%')) then
    bad := bad || ' policies still use is_admin();';
  end if;
  if has_function_privilege('anon', 'public.society_usage(uuid)', 'execute') then bad := bad || ' anon can call society_usage;'; end if;
  if has_function_privilege('anon', 'public.admin_overview()', 'execute') then bad := bad || ' anon can call admin_overview;'; end if;
  if has_function_privilege('anon', 'public.admin_recent_failures(integer)', 'execute') then bad := bad || ' anon can call admin_recent_failures;'; end if;
  if pg_get_functiondef('public.society_usage(uuid)'::regprocedure) ilike '%uid() is null%' then bad := bad || ' society_usage still allows no-JWT callers;'; end if;
  if has_table_privilege('authenticated', 'public.app_admins', 'insert,update,delete,select')
     or has_table_privilege('anon', 'public.app_admins', 'insert,update,delete,select') then bad := bad || ' app_admins is writable or readable by website roles;'; end if;
  if bad <> '' then raise exception 'P0-7 stopped, nothing was changed:%', bad; end if;
end $$;

notify pgrst, 'reload schema';
commit;
