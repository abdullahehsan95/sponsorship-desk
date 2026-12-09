-- 11 December: shared desk inbox (send approved emails, read replies automatically) and the society's own email.
-- Run after 20261209 and 20261210. Additive only; safe to run twice.
begin;

-- The society's own inbox. It gets a copy (CC) of every email the desk sends for the society.
alter table public.societies add column if not exists contact_email text;
alter table public.societies drop constraint if exists societies_contact_email_check;
alter table public.societies add constraint societies_contact_email_check
  check (contact_email is null or (length(contact_email) <= 200 and contact_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[a-z]{2,}$'));

-- Where a reply came from. Pasted replies keep the defaults; workflow 8 fills these for emails it reads itself.
alter table public.replies add column if not exists source text not null default 'paste';
alter table public.replies drop constraint if exists replies_source_check;
alter table public.replies add constraint replies_source_check check (source in ('paste', 'inbox'));
alter table public.replies add column if not exists channel text;
alter table public.replies drop constraint if exists replies_channel_check;
alter table public.replies add constraint replies_channel_check check (channel is null or channel in ('email', 'whatsapp'));
-- The email's Message-ID, so the same email is never read twice.
alter table public.replies add column if not exists message_id text;
create unique index if not exists replies_message_id_key on public.replies (message_id) where message_id is not null;
create index if not exists replies_lead_idx on public.replies (lead_id);

-- Who the desk actually emailed (the test address while TEST_MODE is on), for the Mail record page.
alter table public.drafts add column if not exists sent_to text;
alter table public.drafts add column if not exists sent_via text;
alter table public.drafts drop constraint if exists drafts_sent_via_check;
alter table public.drafts add constraint drafts_sent_via_check check (sent_via is null or sent_via in ('desk', 'manual', 'whatsapp'));

commit;
