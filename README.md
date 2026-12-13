# Sponsorship Desk

A website where LUMS societies keep their sponsor pipeline in one place, get AI-drafted outreach in their
own voice, and approve every email before it goes out. Plain HTML and JavaScript (no build step), Supabase
for accounts, data and files, and the course n8n for the AI workflows.

## Pages

```
(all at the top level, so Vercel serves them as they are)
index.html        landing: who it's for, what it does, Free and Pro plans
signup.html       create a society, or join one with a code / invite link (signup.html?join=CODE)
signin.html       sign in (show password, forgot password, returns you to the page you wanted)
reset.html        forgot password + change password
app.html          Your desk: getting-started checklist, at-a-glance numbers, charts, events
setup.html        set-up wizard: 5 steps + review, "use a sample society", saved at every step
leads.html        add companies one at a time, or import a CSV/Excel sheet or pasted rows (column check, duplicates
                  skipped), download leads as CSV; "Draft with AI" (WhatsApp or email; English, Roman Urdu, mixed or Urdu
                  script; optional ask) or write it yourself; "Use <email>" when an email is hidden in the contact name or notes
import.js         spreadsheet import helpers for leads.html (loads the SheetJS reader only when someone imports)
approvals.html    approval queue: edit, approve, reject; email: copy / open in email app; WhatsApp: Open in WhatsApp
                  (wa.me link with the number and approved text); mark as sent
reply.html        paste a sponsor reply (WhatsApp or email): AI label, amount, confidence, contact details with
                  "Save contact"; or label it yourself
pipeline.html     leads by status, "needs a human" list on top, move leads by hand
deck.html         upload deck and packages, read them into the knowledge base, ask questions with sources
deck-builder.html make a 6-slide sponsorship deck from saved data (no AI): inline editing, Copy Deck Text, Print / Save as PDF;
                  optional company tailoring (8 slides, AI-suggested, via api/deck-tailor.js)
deck-builder.js   slide builder for deck-builder.html (fixed template, gaps instead of guesses)
history.html      every draft, reply, question, upload and failed run, with filters
team.html         invite link, join code, WhatsApp share, roles, hand over presidency, remove / leave
plan.html         usage meters, upgrade to Pro / back to Free (test mode, no payment)
admin.html        owners only: sign-ups, usage, AI cost and failures per society
lib.js            shared: Supabase client, app shell (5 main tabs, sub-tab pills, account menu, usage on every page),
                  n8n caller, uploads
config.js         the only file you edit: Supabase URL, anon key, Pro price, n8n webhook addresses
styles.css        phone-first styling
schema.sql        the whole database for a fresh project (Day 1 + section 8 onwards)
migrations/       changes to run on the existing live database, oldest first
```

## Navigation (12 Dec)

Five main tabs with icons. Under the active tab, a pill row shows that tab's pages plus 1-2 shortcut buttons.
Every page keeps its own address.

```
Desk        app.html (Overview) · setup.html (Society profile) · team.html · plan.html · history.html · admin.html (owners)
Leads       leads.html · contacts.html
Approvals   approvals.html                       badge: drafts waiting for approval
Replies     reply.html · pipeline.html · mail.html   badge: leads that need a human
Deck        deck-builder.html (Make a deck) · deck.html (Files & packages)
Account menu (initial, top right): Society profile · Team · Plan · History · Admin (owners) · How it works ·
            Change password · Sign out
```

The lists live in `NAV` and `MENU_PAGES` in the app shell in `lib.js`. Badges use numbers the Desk, Approvals and
Pipeline pages already load (`navBadge()`); the last value is kept for the browser tab, so no extra queries run.

## Roles and plans

| | President | Approver | Member |
|---|---|---|---|
| Add leads, write and edit drafts, paste replies, upload files | yes | yes | yes |
| Approve or reject drafts | yes | yes | no |
| Invite people, change roles, hand over presidency, change plan, rename society | yes | no | no |
| Delete events, leads, drafts, files | yes | no | no |

Free: 1 event, 10 drafts a month, team of up to 2. Pro: unlimited. All enforced in the database
(triggers + functions), not just hidden buttons. Change the Free team size in `enforce_member_limit()`
and `society_usage()` (the number 3).

## Apply the 9 December changes to the live site

1. **Database.** Supabase > SQL Editor > New query > paste all of
   `migrations/20261209_day2_team_roles_and_pages.sql` > Run. It runs in one transaction and only
   adds or replaces things, so existing societies, events and accounts are kept. Every existing society gets a
   join code.
2. **Password reset emails.** Supabase > Authentication > URL Configuration: the Redirect URLs list must include
   `https://sponsorship-desk-seven.vercel.app/**` (added on Day 1). Supabase's built-in sender is limited to a
   few emails an hour; that's enough for "forgot password".
3. **Website.** Commit the website files. Vercel redeploys in under a minute.
4. **n8n.** As each workflow is published, paste its Production webhook URL into `N8N` in `config.js` and
   commit. Until then the site tells customers that feature isn't switched on yet, offers a manual way
   (write the draft yourself, label the reply yourself) and logs the failure to `ai_runs`, so it shows on the
   admin page.
5. Run the tests below on a phone.

## 10 December: spreadsheet import (apply after the 9 December changes)

1. Supabase > SQL Editor > New query > paste all of `migrations/20261210_leads_import_and_contacts.sql` > Run.
   It adds phone, designation, notes and source to `leads`, and a `lead_contacts` table (extra people at a company,
   for reply contact-extraction later). Additive only; safe to run twice.
2. Commit `leads.html` and the new `import.js`.
3. Tests (phone and laptop):
   - Leads > Import from a spreadsheet > pick an .xlsx with a title row above the headers (e.g. "Sr# | Org Name | POC |
     Desig. | Ph # | E-mail | Remarks"): the preview labels the columns Company, Contact name, Designation, Phone,
     Email, Notes and "Don't import" for Sr#. Import: the companies appear with +92 phone numbers.
   - Import the same file again: "already in your leads, skipped", nothing is added twice.
   - A row with "ali at ke" as email: imported without email, the bad email is kept in the lead's notes.
   - A Google Sheets CSV download, and rows pasted from Excel (with and without a header row) both work.
   - Pick a PDF: "Use a CSV or Excel file" message. Turn off wifi and pick a file: "couldn't reach" message.
   - "Download a template" and "Download as CSV" (next to the lead count) both download files that open in Excel (B8).
   - Second account: cannot see the first society's leads or lead_contacts (RLS).

## Webhook contract (what each n8n workflow receives and returns)

Every call is `POST` with JSON and the header `Authorization: Bearer <Supabase access token>`. The body always
includes `society_id`. **Verify the token first**: HTTP Request to `GET {SUPABASE_URL}/auth/v1/user` with
headers `apikey: <anon key>` and the same `Authorization`; then check in Supabase (service role) that the
returned user id is in `members` for that `society_id`. Refuse with 401 otherwise.

Webhook node settings: Respond = "Using 'Respond to Webhook' node"; allowed origins (CORS) =
`https://sponsorship-desk-seven.vercel.app` (or `*`).

On success reply 200 with the JSON below. On failure reply 4xx/5xx with
`{ "ok": false, "error": "<one plain sentence for the customer>", "logged": true }` after writing the
`ai_runs` row (`logged: true` stops the website writing a second failure row). If the plan limit is hit,
use `"error": "PLAN_LIMIT: The Free plan allows 10 drafts a month. Upgrade to Pro for unlimited drafts."`.

| config key | Request body (besides society_id) | Writes | Success reply |
|---|---|---|---|
| `draft_outreach` | `lead_id`, `event_id` (may be null); optional `society_about: { type, about }` (OI-1, 12 Dec: what the society is and does; workflow 1 prefers `society_profile.society_type` / `about` and uses this as a fallback) | `drafts` (status pending, created_by = caller), `ai_runs` | `{ "ok": true, "draft_id": "<uuid>" }` |
| `index_deck` | `file_id`, `storage_path`, `file_name`, `kind` | `doc_chunks` with metadata `{ society_id, file_id, file_name }`, `ai_runs` | `{ "ok": true, "chunks": 12 }` |
| `classify_reply` | `lead_id`, `text` | `replies`, `leads.status` (+ `amount_mentioned`), `ai_runs` | `{ "label": "interested", "amount": 150000, "confidence": 0.86, "flagged": false, "reply_id": "<uuid>" }` |
| `setup_society` | `file_ids` (new uploads; others are in `uploaded_files`) | `society_profile.style_note` (+ fields), `doc_chunks`, `ai_runs` | `{ "ok": true, "style_note": "..." }` |
| `ask_deck` | `question` | `ai_runs` (workflow `ask_deck`) | `{ "answer": "...", "sources": [{ "file_name": "deck.pdf", "snippet": "..." }] }` |
| `send_email` (optional) | `draft_id` | must check `drafts.status = 'approved'` first; sets it to `sent`, lead `contacted` + `last_contacted_at` | `{ "ok": true }` |

Labels are exactly `interested`, `declined`, `wants_call`, `needs_human`; low confidence goes to `needs_human`.
The `index_deck` metadata must carry `file_id`: the Ask your deck page uses it to show which files are "Ready"
and deletes a file's chunks when the file is deleted. Retrieval must filter on `{ "society_id": ... }`.

**Embedding size:** `doc_chunks.embedding` is `vector(1536)`. Before indexing anything, embed one test string
with the course embedding model and check the vector length. If it isn't 1536, change `vector(1536)` in
`doc_chunks` and in `match_doc_chunks()` first (empty table: `alter table public.doc_chunks alter column
embedding type vector(N);` then re-create the function with `vector(N)`).

## 9 December tests (run on the live site, at least one pass on a phone)

| # | Test | Expected |
|---|------|----------|
| 1 | Sign up a new society on a phone | Lands on the set-up wizard; "Use a sample society" fills labelled sample answers; Next saves each step |
| 2 | Finish the wizard | Review screen shows every answer with Edit links; Finish uploads samples; if n8n is off: "Your answers are saved…" with Try again |
| 3 | Team page as president: copy invite link, open it in a private window, sign up | Joins as Member; appears on the president's Team page |
| 4 | Make them Approver | They can approve on Approvals; a Member only sees "Waiting for the president or an approver" |
| 5 | Make president, from the old president | Roles swap; the old president becomes Approver |
| 6 | Free plan: a 3rd person uses the link | Plain message: Free allows a team of 2 |
| 7 | Leads: add one, then paste three lines in "Add many at once" | All appear; a bad line stays in the box |
| 8 | "Draft with AI" > Write draft, with n8n off | "AI drafting isn't switched on yet…" + Try again; admin page lists the failure |
| 9 | "Write it myself", edit, approve, Mark as sent | Draft moves Waiting > Ready to send > Sent; lead becomes Contacted |
| 10 | Edit an approved draft and save | Goes back to Waiting |
| 11 | Paste a reply and "Label it myself" as Declined | Pipeline shows the lead under Declined |
| 12 | Upgrade to Pro on Plan, then add a 2nd event | Works; pill in the header says Pro |
| 13 | Owner account opens Admin | Societies table + failed runs; a normal account sees "Owners only" and no Admin tab |
| 14 | Forgot password from Sign in | Email arrives; link opens "Choose a new password" |
| 15 | Second society, browser console: `await sb.from('members').select()` | Only its own members |

The database rules were tested on a local Postgres copy of the schema: join codes (wrong code, already in a
society, team limit 2 on Free, unlimited on Pro), only the president changes roles / plan / join code, members
can't edit their own role, approvers can approve and members can't, an edited approved draft returns to pending,
the president can't leave without handing over, other societies see nothing, only owners get admin rows.

# Day 1 notes (8 December)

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
- **Price:** `PRO_PRICE_LABEL` in `config.js` is `Rs 2,500/month`, shown with `PRO_PRICE_NOTE` "Pilot Price". Provisional: cost-based (P0-5), not validated with societies.
- **Embeddings:** `doc_chunks.embedding` is sized 1536 (OpenAI text-embedding-3-small). If the course embedding
model   uses another size, change `vector(1536)` in two places before indexing anything.
- **n8n:** use the `service_role` key in the Supabase credential. Every webhook must still check the caller's
  sign-in token. Draft and event limits are enforced by the database even for n8n.
- **Set-up wizard tables** (`society_profile`, `uploaded_files`, storage bucket `society-files`) are already in
the   schema for Wednesday's work.

## 10 December: WhatsApp, Roman Urdu and reply contacts (no database change)

- **Leads > Draft with AI** asks: send by WhatsApp or email, English / Roman Urdu / mix, and an optional "Ask for"
  (e.g. "Gold package"). These go to workflow 1 as `channel`, `language` and `ask`. The last choice is remembered
  on that device. "Write it myself" makes a WhatsApp draft (no subject) or an email draft.
- **Approvals.** A draft with no subject is a WhatsApp message: no subject box, and once approved an
  "Open in WhatsApp" button opens wa.me with the lead's number (0300... becomes 92300...) and the approved text.
  The person presses send in WhatsApp, then "Mark as sent". Nothing is sent automatically.
- **Paste a reply** asks where the reply came from and sends `channel` to workflow 3. Workflow 3 returns
  `contacts` (only details that appear in the reply). Each one with a phone or email gets a "Save contact" button:
  it adds a `lead_contacts` row (source whatsapp or reply, linked to the reply) and fills the lead's empty
  phone / email / name. Needs the 10 December migration.
- Tests:
  - A lead with only a phone: Draft with AI defaults to WhatsApp. Pick Roman Urdu, Write draft with AI: the draft
    on Approvals has no subject and reads in Roman Urdu. Approve > Open in WhatsApp opens the chat with the text.
  - A lead with no phone: approving a WhatsApp draft warns that WhatsApp will ask you to pick the chat.
  - Paste "Ji 6 lac wala Gold theek hai, Bilal (Brand Manager) 0321 5550002 se baat karein" from WhatsApp: Interested,
    Rs 600,000, and Bilal with "Save contact". Save: the lead now shows the +92 number.

## 11 December: shared desk inbox, society email, Mail record

**Order to apply everything (Day 2 onwards), all at once:**
1. Supabase > SQL Editor, run each file in `migrations/` in name order:
   `20261209_day2_team_roles_and_pages.sql`, `20261209b_embeddings_1024.sql` (course embed model is 1024 numbers),
   `20261210_leads_import_and_contacts.sql`, `20261211_desk_inbox_and_society_email.sql`. Each is additive and safe to run twice.
2. Push the website files. Vercel redeploys.
3. In n8n, publish workflows 1 to 8 (the site's webhook addresses are already in `config.js`).

**What's new**
- **Society email** (Set-up, step 1, president only). Every email the desk sends for the society is CC'd to it.
- **Workflow 7, Send approved email** (`send_email`). "Send email" on Approvals sends from the shared desk Gmail
  `sponsorshipdesk.group5@gmail.com`, shown as "<Society name> via Sponsorship Desk", with Reply-To
  `sponsorshipdesk.group5+l-<lead id>@gmail.com`. Only approved email drafts; WhatsApp drafts are refused.
  `TEST_MODE` (Settings node) is on: every email goes to `TEST_TO` with "[TEST, would go to …]" in the subject.
- **Workflow 8, Read replies from desk inbox.** Reads new mail in the desk Gmail, finds the lead from the +tag,
  labels the reply with the same rules as workflow 3, saves it (source `inbox`, never twice: Message-ID), updates
  the lead, and saves the sender and any phone/email written in the reply as lead contacts.
- **Mail record** page (`mail.html`): every email and WhatsApp message sent and every reply, by company, with
  filters (waiting for a reply, replied, needs a human), search and CSV download.

**Turning on the desk Gmail (one time)**
1. In the Gmail account: 2-step verification on, then create an app password.
2. n8n > Credentials: **SMTP** `Sponsorship Desk Gmail (SMTP)` (smtp.gmail.com, 465, SSL, the Gmail address, the app
   password) and **IMAP** `Sponsorship Desk Gmail (IMAP)` (imap.gmail.com, 993, SSL, same login).
3. Workflow 7: open "Send from desk Gmail", pick the SMTP credential, then in "Build email" set `SMTP_READY = true`.
   Workflow 8: open "New email in desk inbox", pick the IMAP credential, then in "Route email" set `IMAP_READY = true`.
   (n8n pre-fills another project's mail credential on these nodes; the switches stop anything being sent or read
   until the right one is chosen.)
4. For real sending, set `TEST_MODE` to false in workflow 7's Settings.

**Tests**
- Set-up: enter a society email, Next; a member can't change it. A bad address is refused.
- Approve an email draft, Send email: Mail record shows it, the test inbox gets it with the society CC'd.
- Reply to that email from another account: within a minute it appears on Mail record and Pipeline with a label;
  the sender appears on the lead. Send the same email twice: it is read once.
- Restyling: colours, fonts, corners and shadows are the settings at the top of `styles.css`.

## Look and feel (redesign, 9 December)

- Dark and light mode. `theme.js` (loaded in every page's `<head>`) picks the saved choice, or the device setting the
  first time, and adds the sun/moon toggle to the top bar. The choice is saved in the browser (`sd-theme`).
- All colours, fonts, radii and shadows are settings at the top of `styles.css`: `:root` holds the light theme and
  `html[data-theme="dark"]` the dark one. Change a colour there and every page follows.
- Motion: cards and lists rise in on load, landing sections fade in on scroll, buttons have a light sweep, the theme
  switch and page changes cross-fade where the browser supports it. Everything is switched off for people who set
  "reduce motion" on their device.
- Font: Inter from Google Fonts, with the system font as fallback.

## 12 December: first draft in 3 minutes, Contacts, packages, walkthrough

- **Quick start.** Sign-up now lands on the desk (not the set-up wizard) with three steps: upload the deck, add one
  company, write the first AI draft (email or WhatsApp, any of the three languages). The draft shows on the desk with a
  link to approve it. Set-up, events, packages, import, team and replies become an optional "Make your drafts better" list.
- **Contacts** (`contacts.html`): every person a society can reach, from the lead's main contact plus `lead_contacts`
  (imports, replies, desk inbox, added by hand). Filters, search, CSV export, "Make main contact" (drafts go to the main
  contact). SQL view `society_contacts` gives the same list for reports.
- **WhatsApp drafts show who they're for**: name, designation and number on the approval card, with "Copy number".
  Workflow 1 saves `channel`, `language`, `ask`, `package_id`, `to_name`, `to_phone`, `to_email` on the draft and returns
  `{ ok, draft_id, channel, language, to: { company, name, designation, phone, email } }`.
- **Packages** on Deck & packages (`packages` table, events covered, in kind). "Ask for" on a draft picks one.
- **Phone numbers in imports**: several phone columns (Phone + WhatsApp), several numbers in one cell, `3001234567`
  (Excel dropped the 0), `+92 (0)300`, `0092`, Excel scientific notation (flagged, exact value read from .xlsx), mobiles
  preferred as the main number, extra numbers kept in notes. Exports write `0300 1234567` so Excel keeps the 0.
- **Walkthrough** (`tour.html`): animated tour of every feature, linked from the landing page, the quick start and the
  account menu.
- **Free plan**: team of 2 (was 3), 1 event, 10 drafts a month.
- Desk inbox replies now save `from_name`, `from_email`, `subject` (shown on the Mail record); contacts found there have
  source `inbox`.
- Tests: `tests/t_phone.js` (phone parsing), `tests/browser/qs_test.js` (quick start, Contacts, packages picker; runs
  against `tests/browser/mock-supabase.js`, fictional data), `tests/browser/shoot.js` (screenshots of every page).

## Sponsorship deck generator (feat/sponsorship-deck, no database change)

`deck-builder.html` ("Make a deck" tab, also linked from Deck & packages) builds a 6-slide deck: Cover, About the
Society & Event, Audience & Brand Fit, Sponsorship Tiers & Deliverables, Expected Reach / Impact, Next Steps & Contact.

- **Data, read only**: `societies` (name, university, contact_email), `society_profile` (society_type, about,
  sponsor_categories, funding_types, events_planned, past_sponsors, president_name, deadline), `events`, `leads`,
  `packages` (only those covering the chosen event; empty `event_ids` = every event). Before migration 20261216 the
  society type and about come from the copy Set-up keeps in the browser (`sd-about:<society id>`).
- **No AI and no n8n**: a fixed template. Nothing is written to Supabase.
- **OI-1 guardrails**: an empty society type, about, event description, audience, president or email shows a
  highlighted gap such as "[Add one or two sentences on what your society does...]". The deck never guesses.
  Every figure on the reach slide has an "Estimate" badge and a footnote saying it is a projection, not audited.
- **Editing**: click any text on a slide. Edits are kept in this browser only (`localStorage`, key
  `sd-deck:<society>:<event>:<lead or general>`); "Reset slide" and "Reset all edits" undo them.
- **Copy Deck Text** copies every slide as plain text. **Print / Save as PDF** calls `window.print()`; the page's own
  `@media print` rules print one slide per A4 landscape page with the app bar and buttons hidden. It warns first if
  gaps are still empty.
- Deep link: `deck-builder.html?lead=<lead id>` (and optionally `&event=<event id>`).
- Tests: `tests/browser/deck_builder_test.js` with `tests/browser/mock-deck.js` (fictional data, schema field names).

### 12 Dec upgrades: company tailoring, 3 themes, logo and photos (no database change)

- **Tailor for a specific company (optional)**: pick a lead or type any company and industry, then "Research &
  Tailor Slides". The page calls `POST /api/deck-tailor` (Vercel function in `api/deck-tailor.js`, read only: no
  database, storage or n8n). It checks the Supabase sign-in, then asks the course's OpenAI-compatible model for
  sponsor-fit notes. A "Sponsor Fit Insights" card shows them, slide 1 gets a co-branded subtitle and two slides are
  added after the audience slide: 4 "Why [Company] × [Society]" and 5 "Activation ideas" (8 slides in all).
  Leave the box blank and the deck stays the 6-slide general deck.
  - **Switched off until a key is set**: add `DECK_TAILOR_API_KEY` in Vercel (Settings > Environment Variables),
    optionally `DECK_TAILOR_BASE_URL` (default `https://ai-120oss.devplusops.com/v1`, the endpoint the n8n
    workflows use) and `DECK_TAILOR_MODEL` (if not set, the first chat model listed at `<base URL>/models`;
    names containing "embed" are skipped). Without the key the function answers 503 and the page says research isn't switched on, with
    "Try again". Any other failure also shows "Try again"; the deck is never left half-changed.
  - **OI-1**: the model has no live web access, so every research line is labelled "AI-suggested · not verified",
    underlined on the slides until edited, marked "[AI-suggested, check]" in Copy Deck Text, and Print asks you to
    check them first. It only receives the society facts already saved; society type and about stay gaps if empty.
  - Kept in this browser: `sd-deck-tailor:<society>`; edits for a tailored deck use `sd-deck:<society>:<event>:co-<company>`.
- **3 deck themes**: Classic Navy, Editorial Dark, Campus Minimal (`#slides[data-theme]`, CSS variables; choice kept
  in `sd-deck-theme`). Print keeps theme colours (`print-color-adjust: exact`), one slide per A4 landscape page.
- **Logo and photos (optional)**: Society logo on slide 1 (`object-fit: contain`), past event photo on slide 2 and
  audience photo on slide 3 (`object-fit: cover`). Each is shrunk on a `<canvas>` to at most 1200 px (JPEG 0.82; the
  logo keeps transparency) and kept only in this browser (`sd-deck-img:<society>:<slot>`); nothing is uploaded.
  "Remove" takes it off. A test deck with all three images prints to about 1.5 MB.
- Tests: `tests/browser/deck_upgrade_test.js` (83 checks, `/api/deck-tailor` mocked, plus unit checks of the function).

## 13 December: lead card emails and site-wide edge cases (no database change)

- **Lead cards** (`9d815fb`): when a lead and its contacts have no email but one appears in `contact_name` or `notes`
  (messy CSV imports), the "No email for X yet" warning offers **Use <email>**, which saves it to `leads.contact_email`
  only when clicked. Long notes clamp to 3 lines with Show more / Show less. Test: `tests/browser/lead_card_test.js`.
- **Site-wide audit** (`cbcc810`): "null"/"undefined"/"N/A" values hidden; long unbroken names wrap at 375 px;
  duplicate companies matched ignoring case, spacing, punctuation and "Pvt Ltd"; deep links focus the item after
  loading; one request at a time on every AI and insert button; unsaved "About your society" text survives a refresh;
  long replies, mail and deck answers clamp; stack-trace errors from n8n shown as a plain message; sturdier JSON
  parsing in `/api/deck-tailor`; contrast fixes. Test: `tests/browser/audit_test.js` (181 checks).
- **Deck tailoring status:** `DECK_TAILOR_API_KEY` was set in Vercel on 13 Dec. The research comes from the model's
  general knowledge, not a web search, and `/api/deck-tailor` writes no `ai_runs` row.
- **Languages:** drafts support English, Roman Urdu, mixed and Urdu script. Punjabi is **not** supported: it would
  need workflow 1 and the `drafts_language_check` constraint to accept it.
