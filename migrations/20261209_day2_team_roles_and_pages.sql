-- =====================================================================
-- Sponsorship Desk, 9 December: team roles, joining by code, plan
-- switching, set-up wizard fields, richer usage and admin numbers.
--
-- Run ONCE on the live project: SQL Editor > New query > paste all > Run.
-- (schema.sql already includes all of this for a fresh install.)
-- Safe to run on the Day 1 database: it only adds and replaces.
--
-- Roles:
--   president  runs the society: approves drafts, manages the team, changes plan
--   approver   may approve or reject drafts (the president hands this out)
--   member     adds leads, writes and edits drafts, pastes replies
-- Team size: Free = up to 2 people, Pro = unlimited (TEAM_LIMIT_FREE below).
-- =====================================================================

begin;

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

commit;
