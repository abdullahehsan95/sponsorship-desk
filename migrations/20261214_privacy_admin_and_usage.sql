-- P0-7 (Day 3, prepared 11 Dec, NOT YET RUN on production): privacy fix. Run only after approval.
--
-- What it does:
--   1. society_usage(): signed-out visitors can no longer call it. Signed-in members and n8n (service role) still can.
--   2. admin_overview(): same tidy-up (it already returned nothing to non-admins).
--   3. The owner/admin account can no longer read other societies' private rows (leads, drafts, replies,
--      contacts, packages, files, events, profile, members, societies incl. join codes, AI run details).
--      Members are unaffected: every policy keeps its is_member()/created_by part exactly as before.
--   4. Admin statistics stay: admin_overview() is unchanged (counts only), and a new admin_recent_failures()
--      gives the admin page the failed-runs list with emails and phone numbers masked.
-- All in one transaction: if any policy name differs from what we expect, nothing is changed.

begin;

-- 1. society_usage(): no signed-out callers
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

-- 4. Failed runs for the admin page, without private content
create or replace function public.admin_recent_failures(n integer default 25)
returns table (workflow text, society_name text, created_at timestamptz, error text)
language sql stable security definer set search_path = public as $$
  select r.workflow, s.name, r.created_at,
         left(regexp_replace(regexp_replace(coalesce(r.error, ''),
              '[^[:space:]@"<>]+@[^[:space:]@"<>]+', '[email]', 'g'),
              '\+?[0-9][0-9 ()-]{7,}[0-9]', '[number]', 'g'), 300)
  from public.ai_runs r
  left join public.societies s on s.id = r.society_id
  where public.is_admin() and r.status = 'failed'
  order by r.created_at desc
  limit least(greatest(coalesce(n, 25), 1), 100);
$$;
revoke execute on function public.admin_recent_failures(integer) from public, anon;
grant  execute on function public.admin_recent_failures(integer) to authenticated;

-- Safety net: stop (and undo everything above) if any policy still mentions is_admin()
do $$
declare left_over int;
begin
  select count(*) into left_over from pg_policies
  where schemaname in ('public', 'storage')
    and (coalesce(qual, '') ilike '%is_admin%' or coalesce(with_check, '') ilike '%is_admin%');
  if left_over > 0 then
    raise exception 'P0-7 stopped: % policy(ies) still use is_admin(). Nothing was changed.', left_over;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
