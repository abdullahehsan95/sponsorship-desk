-- 12 December: sponsorship packages, what each draft was for, who sent each inbox reply,
-- and one contacts list per society.
-- Run after 20261211. Additive only; safe to run twice.
begin;

-- 1. Sponsorship packages (Gold, Title sponsor, food stall...). "Ask for" on a draft picks one.
--    event_ids lists the events a package covers; empty means every event.
create table if not exists public.packages (
  id           uuid primary key default gen_random_uuid(),
  society_id   uuid not null references public.societies(id) on delete cascade,
  name         text not null check (length(name) between 1 and 80),
  amount       numeric(14, 2) check (amount >= 0),
  includes     text check (length(includes) <= 600),
  event_ids    uuid[] not null default '{}',
  in_kind      boolean not null default false,
  created_at   timestamptz not null default now()
);
create index if not exists packages_society_idx on public.packages (society_id);

alter table public.packages enable row level security;
drop policy if exists "members read packages" on public.packages;
drop policy if exists "approvers add packages" on public.packages;
drop policy if exists "approvers edit packages" on public.packages;
drop policy if exists "approvers delete packages" on public.packages;
create policy "members read packages" on public.packages for select to authenticated
  using (public.is_member(society_id) or public.is_admin());
create policy "approvers add packages" on public.packages for insert to authenticated
  with check (public.is_approver(society_id));
create policy "approvers edit packages" on public.packages for update to authenticated
  using (public.is_approver(society_id)) with check (public.is_approver(society_id));
create policy "approvers delete packages" on public.packages for delete to authenticated
  using (public.is_approver(society_id));
grant select, insert, update, delete on public.packages to authenticated;
grant all on public.packages to service_role;

-- 2. What each draft was written for, and to whom (shown on approvals and the Mail record).
alter table public.drafts add column if not exists channel text;
alter table public.drafts drop constraint if exists drafts_channel_check;
alter table public.drafts add constraint drafts_channel_check check (channel is null or channel in ('email', 'whatsapp'));
alter table public.drafts add column if not exists language text;
alter table public.drafts drop constraint if exists drafts_language_check;
alter table public.drafts add constraint drafts_language_check check (language is null or language in ('english', 'roman_urdu', 'mixed'));
alter table public.drafts add column if not exists ask text check (length(ask) <= 200);
alter table public.drafts add column if not exists package_id uuid references public.packages(id) on delete set null;
alter table public.drafts add column if not exists to_name  text check (length(to_name) <= 120);
alter table public.drafts add column if not exists to_phone text check (length(to_phone) <= 40);
alter table public.drafts add column if not exists to_email text check (length(to_email) <= 200);

-- 3. Who sent a reply that the desk inbox read, and its subject (Mail record).
alter table public.replies add column if not exists from_name  text check (length(from_name) <= 160);
alter table public.replies add column if not exists from_email text check (length(from_email) <= 200);
alter table public.replies add column if not exists subject    text check (length(subject) <= 300);

-- 4. Contacts: let a contact be added by hand or from the Contacts page without a reply,
--    and keep a person's role at the company.
alter table public.lead_contacts drop constraint if exists lead_contacts_source_check;
alter table public.lead_contacts add constraint lead_contacts_source_check
  check (source in ('manual', 'reply', 'whatsapp', 'import', 'inbox'));

-- One list of every contact a society has: the main contact on each lead plus everyone
-- in lead_contacts. Runs with the caller's rights, so each society sees only its own.
create or replace view public.society_contacts with (security_invoker = true) as
  select l.society_id, l.id as lead_id, l.company, null::uuid as contact_id,
         l.contact_name as name, l.contact_designation as designation,
         l.contact_email as email, l.contact_phone as phone,
         l.source, true as is_main, l.created_at
    from public.leads l
   where coalesce(l.contact_email, l.contact_phone, l.contact_name) is not null
  union all
  select c.society_id, c.lead_id, l.company, c.id,
         c.name, c.designation, c.email, c.phone,
         c.source, false, c.created_at
    from public.lead_contacts c
    join public.leads l on l.id = c.lead_id;
grant select on public.society_contacts to authenticated;

commit;
