-- =====================================================================
-- Sponsorship Desk, 10 December: spreadsheet import and richer contacts.
--
-- Run ONCE on the live project, AFTER 20261209_day2_team_roles_and_pages.sql:
-- SQL Editor > New query > paste all > Run. Only adds things; nothing is
-- removed and existing leads are kept. (schema.sql already includes this.)
-- =====================================================================

begin;

-- 1. More about each lead's main contact, plus where the lead came from.
alter table public.leads add column if not exists contact_phone       text check (length(contact_phone) <= 40);
alter table public.leads add column if not exists contact_designation text check (length(contact_designation) <= 120);
alter table public.leads add column if not exists notes               text check (length(notes) <= 1000);
alter table public.leads add column if not exists source              text not null default 'manual'
  check (source in ('manual', 'import', 'reply', 'whatsapp'));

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

commit;
