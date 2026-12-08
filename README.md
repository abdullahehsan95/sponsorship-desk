# Sponsorship Desk: 8 December build

Today's pieces: landing page, sign-up, sign-in, sign-out, a first "new event" page, and the Supabase
database with row-level security. Plain HTML and JavaScript, no build step, so it deploys by drag and drop.

```
index.html   landing page: who it's for, what it does, pricing
signup.html  create account + society name
signin.html  sign in
app.html     signed-in page: society, plan, usage, events, new event, sign out
lib.js       shared helpers: Supabase client, friendly error messages
config.js    the only file you edit: Supabase URL, anon key, Pro price
styles.css   styling, works on phones
schema.sql   database: tables, RLS policies, plan limits, approval rules, admin function, storage
```

Live setup: Supabase project `sponsorship-desk` (Tokyo region), deployed on Vercel from this repository.

## Set-up, in order (about 30 minutes)

### 1. Supabase (role 2)
1. Create a project at supabase.com (free plan). Region: Asia-Pacific.
2. **SQL Editor > New query**: paste all of `schema.sql` and click **Run**. It should finish with no errors.
3. **Authentication > Sign In / Providers > Email**: turn **Confirm email off**. Supabase's built-in email
   sender allows only a few emails an hour, which would block markers and real users signing up.
   (The site still works if you leave it on: users get a "check your email" message.)
4. **Project Settings > API**: copy the **Project URL** and the **anon public** key into `config.js`.
   Never put the `service_role` key in the website; that one goes only into n8n credentials.

### 2. Deploy (role 1)
1. Put these files in a GitHub repository (this one: `abdullahehsan95/sponsorship-desk`).
2. In Vercel: **Add New > Project > Import** the repository. Framework preset: **Other**. No build command.
   Vercel gives a live address and redeploys on every commit.
3. Back in Supabase, **Authentication > URL Configuration**: set **Site URL** to the Vercel address and add
   `https://<your-site>.vercel.app/**` to **Redirect URLs**.

### 3. Make yourselves owners (role 2)
Sign up on the live site with the owner email, then run in the SQL editor:
```sql
insert into public.app_admins (user_id)
select id from auth.users where email = 'owner@example.com';
```

## Today's gate: tests to run on the live site

Use a phone for at least one run, and fresh emails each time.

| # | Test | Expected |
|---|------|----------|
| 1 | Open the address on a phone | Landing says who it's for, what it does, the plans; no sideways scrolling |
| 2 | Sign up as Society A | Lands on "Your desk" showing the society, Free, President |
| 3 | Add one event | Event appears; usage shows 1 of 1 event |
| 4 | Add a second event | Clear message: Free plan allows 1 event, upgrade for more. Nothing saved |
| 5 | Sign out, sign in again | Same society and event come back |
| 6 | Sign up as Society B in a private window | Sees no events from A |
| 7 | Wrong password on sign-in | Plain message, no technical error |
| 8 | Open `app.html` while signed out | Sent to sign-in |
| 9 | Isolation check from the browser console, signed in as B: `await sb.from('events').select()` | Returns only B's events (an empty list) |

The database rules were also tested directly: a second society cannot read or insert into the first one's
data or storage folder, the 10-drafts-a-month and 1-event Free limits hold (including for n8n), only the
president can approve or reject a draft, an edited approved draft goes back to pending, a member cannot make
themselves president, and only `app_admins` users get rows from `admin_overview()`.

## Notes for the next days
- **Price:** `PRO_PRICE_LABEL` in `config.js` shows `Rs ___ / month` until A11 numbers are measured. Set it by Friday.
- **Embeddings:** `doc_chunks.embedding` is sized 1536 (OpenAI text-embedding-3-small). If the course embedding
  model uses another size, change `vector(1536)` in two places before indexing anything.
- **n8n:** use the `service_role` key in the Supabase credential. Every webhook must still check the caller's
  sign-in token. Draft and event limits are enforced by the database even for n8n.
- **Set-up wizard tables** (`society_profile`, `uploaded_files`, storage bucket `society-files`) are already in
  the schema for Wednesday's work.
