-- Migration 20261213, run on the live database on 10 December 2026 (Day 3). P0-1: store the new AI outputs that
-- workflows 1 and 3 already return. The number keeps the file after 20261212 in run order (these
-- file numbers are run order, not calendar dates). Additive only: adds columns and allows 'urdu'.
-- Nothing existing is deleted or changed. Safe to run twice. Live constraint name checked: drafts_language_check.
begin;

-- 1. Drafts: allow Urdu script, store the message type and the checker output (check, tips, detail)
alter table public.drafts drop constraint if exists drafts_language_check;
alter table public.drafts add constraint drafts_language_check
  check (language is null or language in ('english', 'roman_urdu', 'mixed', 'urdu'));

alter table public.drafts add column if not exists message_type text;
alter table public.drafts drop constraint if exists drafts_message_type_check;
alter table public.drafts add constraint drafts_message_type_check
  check (message_type is null or message_type in ('first_pitch', 'follow_up', 'thank_you', 'renewal', 'in_kind'));

alter table public.drafts add column if not exists meta jsonb;

-- 2. Replies: store the reply reader's extra outputs
alter table public.replies add column if not exists stage text;
alter table public.replies drop constraint if exists replies_stage_check;
alter table public.replies add constraint replies_stage_check
  check (stage is null or stage in ('ready_to_sponsor', 'needs_info', 'wants_call', 'not_now', 'declined', 'redirected', 'needs_human'));

alter table public.replies add column if not exists sentiment text;
alter table public.replies drop constraint if exists replies_sentiment_check;
alter table public.replies add constraint replies_sentiment_check
  check (sentiment is null or sentiment in ('positive', 'neutral', 'negative'));

alter table public.replies add column if not exists next_step jsonb;
alter table public.replies add column if not exists rules text[];
alter table public.replies add column if not exists asks_for text[];

commit;

-- Tell the Supabase API about the new columns straight away.
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------
-- UNDO (only if something goes wrong; not part of the migration):
-- begin;
-- alter table public.replies drop column if exists asks_for, drop column if exists rules,
--   drop column if exists next_step, drop column if exists sentiment, drop column if exists stage;
-- alter table public.drafts drop column if exists meta, drop column if exists message_type;
-- alter table public.drafts drop constraint if exists drafts_language_check;
-- alter table public.drafts add constraint drafts_language_check
--   check (language is null or language in ('english', 'roman_urdu', 'mixed'));  -- fails if any 'urdu' rows exist by then
-- commit;
