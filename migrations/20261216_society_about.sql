-- Migration 20261216 (run order after 20261215; file numbers are run order, not calendar dates).
-- Written 12 Dec 2026 for open item OI-1 (External User 01: the AI described a filmmaking society as a
-- business society, because nothing in the database said what the society is or does).
--
-- STATUS: RUN on production on 12 Dec 2026 (exact time not recorded), with PR #3 (merge commit c3fc05f).
-- The 2-row column check (society_type and about, both text) is still to be recorded in CHANGELOG-day3.md.
--
-- What it does (additive only, safe to run twice, nothing existing is changed or deleted):
--   society_profile.society_type  what kind of society it is (pick list on the site)
--   society_profile.about         one or two sentences: what the society does
-- Row-level security: unchanged. The existing society_profile policies (members read / create / edit their
-- own society's row) already cover new columns.
-- The website works before AND after this migration: if the columns are missing it saves the rest of the
-- profile and sends the two values with the draft request instead.
begin;

alter table public.society_profile add column if not exists society_type text;
alter table public.society_profile drop constraint if exists society_profile_society_type_check;
alter table public.society_profile add constraint society_profile_society_type_check
  check (society_type is null or society_type in (
    'arts_culture', 'business_finance', 'community_service', 'debating_literary', 'film_media',
    'music_performing', 'religious', 'science_tech', 'sports', 'other'));

alter table public.society_profile add column if not exists about text;
alter table public.society_profile drop constraint if exists society_profile_about_check;
alter table public.society_profile add constraint society_profile_about_check
  check (about is null or length(about) <= 400);

-- Ask PostgREST to pick up the new columns straight away.
notify pgrst, 'reload schema';

commit;

-- ---------------------------------------------------------------------------------------------
-- VERIFY (read-only, run after the migration). Expected: 2 rows, both data_type = text.
-- select column_name, data_type from information_schema.columns
--  where table_schema = 'public' and table_name = 'society_profile' and column_name in ('society_type', 'about');
--
-- ROLLBACK (only if needed; drops the two columns and anything typed into them):
-- begin;
-- alter table public.society_profile drop constraint if exists society_profile_society_type_check;
-- alter table public.society_profile drop constraint if exists society_profile_about_check;
-- alter table public.society_profile drop column if exists society_type;
-- alter table public.society_profile drop column if exists about;
-- notify pgrst, 'reload schema';
-- commit;
