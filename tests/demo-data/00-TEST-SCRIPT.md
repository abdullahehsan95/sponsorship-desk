# Sponsorship Desk test set: Lens Society (Demo)

One fictional society, with everything sign-up and set-up ask for. Matches the live site at `cbcc810` (15 Dec).
Everything is made up: companies end in "(Demo)", emails use `.example`, and phones use the fictional 0300 555xxxx range.
The one exception is the sponsor contact you type yourself: **<YOUR PERSONAL EMAIL>**.

**Safety:** sending is paused and test mode is on. Nothing in this script sends an email, and "Send email" is never pressed. Even if it were, test mode only delivers to the desk inbox, never to a sponsor address, so your personal email gets nothing. That's fine here, because replies are pasted by hand.
**Free plan limits:** 1 event, 10 AI drafts a month, team of 2. This script uses about 4 drafts.

## Files
| File | Use |
|---|---|
| `01-lens-society-deck.pdf` | Real-looking 7-slide deck (8 KB). Upload in quick start step 1, or on Deck. |
| `02-OVERSIZED-over-10MB.pdf` | 14.9 MB. Must be refused. |
| `03-leads-lens-society.csv` / `.xlsx` | 11 sponsor rows with every messy case. The Excel file has a title row above the header on purpose. |
| `04-past-outreach-email-sample.txt` | "Samples of what you send" on Set-up. |
| `05-sponsor-replies-to-paste.md` | 7 replies with the expected label and amount. |

## A. Sign up (about 1 min)
- Society name: `Lens Society (Demo)`. Email: a new address of yours (a + alias works, e.g. yourname+lens1@…). Password: your choice, 8+ characters, never shown on screen.
- **Expect:** you land straight on "Your first AI draft in 3 minutes" (there's no confirmation email).

## B. Quick start (target: under 3 min to the first draft)
1. **Step 1, refusal:** choose `02-OVERSIZED-over-10MB.pdf`, then press Upload and read it.
   **Expect:** red "Not uploaded. … is 14.2 MB, over the 10 MB limit …", and step 1 stays un-ticked.
2. **Step 1, real deck:** choose `01-lens-society-deck.pdf`, then press Upload and read it.
   **Expect:** "Uploading… (1 of 2)", then "Reading your deck… (2 of 2)", then "Uploaded and read". Step 1 is ticked.
   If you see "uploaded, but the AI couldn't read it", note the message and press "Continue without a deck". That's a deck-reading (workflow 2) problem.
   *Demo option:* skip the real deck and press "Continue without a deck".
3. **Step 2:** Company `Acme Telecom (Demo)`, Contact `Sara Ali`, Email **<YOUR PERSONAL EMAIL>**. Leave WhatsApp empty.
   **Expect:** "Done: Acme Telecom (Demo)."
4. **Step 3:** Send by Email, English. Type of society: **Film and media**. What does your society do: `We make short films and run Reel Fest, a three-day student film festival`.
   **Expect:** the blue line "The AI will write as: Lens Society (Demo) · Film and media · "We make short films…" · using your deck" (or "no deck…").
5. Press **Write my first draft**.
   **Expect:** a draft in roughly 10 to 20 seconds that describes a film society and Reel Fest. With the deck, it quotes real figures (1,200 audience, 12-14 Feb, Gold Rs 200,000). It never says "business society", "leading" or "premier". Note the seconds shown.
6. Press **Review, edit and approve**, then **Approve**. **Expect:** the draft moves to "Ready to send", the paused or test-mode notice shows, and nothing is sent.

## C. Set-up page (Settings > Tell us about your society)
| Field | Value |
|---|---|
| Society name | Lens Society (Demo) |
| University | LUMS |
| Type of society | Film and media (already filled from quick start) |
| What does your society do? | already filled from quick start |
| Society email | `sponsorships@lens-society.example` |
| President's name | `Hamza Qureshi` |
| Events this year | 3 |
| Event name | `Reel Fest 2027 (Demo)` |
| Start / end date | 12 Feb 2027 / 14 Feb 2027 |
| Expected audience | 1200 |
| Sponsorship goal (Rs) | 600000 |
| Venue | `Campus Main Auditorium` |
| Sponsorship types | Cash, In-kind, Title |
| Typical amount | 100000 to 400000 |
| Past sponsors | Northwind Juices (Demo) / Bluepeak Bank (Demo) / CamGear Pakistan (Demo) (one per line) |
| Target per event / raise by | 600000 / 31 Jan 2027 |
| Sponsor categories | Telecom, Banking and fintech, Food drinks FMCG, Media |
| Tone | Friendly |
| Samples | `04-past-outreach-email-sample.txt` |
| Style note | leave blank, so the AI writes one |
**Expect:** it saves. After a reload, type and About still show. A style note appears after the samples are read (workflow 5).
This is the Free plan's 1 event. Adding a second event should show "The Free plan allows 1 event…".

## D. Packages (Deck > Your packages)
| Name | Amount (Rs) | Includes | In kind |
|---|---|---|---|
| Title Sponsor | 400000 | Presented-by branding, stage, 2-min brand film, stall, 10 passes | no |
| Gold | 200000 | Logo on poster, screen and trailer, named award, 3-day stall, 6 passes | no |
| Silver | 100000 | Logo on screen and social, 1-day stall, 4 passes | no |
| Food or drinks stall | (empty) | Products for 1,200 guests for an exclusive stall and social mentions | yes |

## E. Import leads (Leads > Import)
Upload `03-leads-lens-society.xlsx` (or the CSV), and choose event Reel Fest 2027 (Demo).
**Expect** (checked against the site's own import code):
- Columns map to Sr# → Don't import, Company, Contact name, Designation, Phone, Email, Remarks → Notes. The Excel title row is skipped.
- **9 imported**, 1 duplicate skipped (Acme Telecom (Demo), already added in quick start), 1 empty row skipped, 1 bad email moved to notes (Crunchy Bites).
- Phones become +92 format. Skyline keeps its second number in notes.
- Chai Point Cafe (phone only) opens on WhatsApp. CamGear (email only) opens on email.
- **Pixel Studios** shows "Use sales@pixelstudios.example" (email found in the contact name). **Urban Threads** shows "Use mariam@urbanthreads.example" (found in the notes). Click one: it's saved only on click.

## F. More drafts (Leads)
- Northwind Juices: Email, English, Ask for "Food or drinks stall". **Expect:** an in-kind ask, with no cash amount invented.
- Chai Point Cafe: WhatsApp, Roman Urdu. **Expect:** a short message (about 40-90 words), no subject, and an "Open in WhatsApp" option after approval. Don't send it.
- Bluepeak Bank: Email, Mix of both, Ask for Gold.

## G. Replies (Replies tab)
Paste R1 to R7 from `05-sponsor-replies-to-paste.md`. Check each label and amount against its table.

## H. Pipeline and History
- **Pipeline:** Acme is under Wants a call, Northwind/Bluepeak/Chai Point/StreamBox under Interested, CamGear under Declined, and Skyline under Needs a human (with a badge on the Replies tab).
- **History:** shows the drafts, the approval and the replies, newest first.

## I. Deck tailoring (Deck > Make a deck)
- **Expect:** the general deck has 6 slides from your profile, event and packages. Empty facts are highlighted as gaps.
- Tailor: Company `Jazz`, Industry `Telecom`. **Expect:** the "Sponsor Fit Insights · Jazz" card ("AI-suggested · not verified") and 8 slides. "Back to the general deck" returns to 6.
- A second try: `StreamBox Pakistan (Demo)`, Media. **Expect:** it says it doesn't know the company, or gives low confidence. It must not make up facts.

## J. Ask your deck (Deck > Ask)
Only if the deck was read in B2.
- "How much is the Gold package and what does it include?" **Expect:** Rs 200,000, logo, named award, stall, 6 passes, with the deck as the source.
- "Who sponsored Reel Fest 2026?" **Expect:** Northwind Juices, Bluepeak Bank, CamGear Pakistan.
- "What is our Instagram follower count?" **Expect:** 8,400.
- "Do we have a sponsor in Dubai?" **Expect:** it says the documents don't say.

## K. Team (Team page, optional)
- Copy the invite link and open it in another private window. A second person signs up with their own email and joins as a member.
- **Expect:** the member can draft but not approve. Free allows a team of 2, so a third person is refused with the "team of 2" message unless the plan is Pro.

## Pass sheet
| Step | Pass? | Note (time, message) |
|---|---|---|
| A sign-up | | |
| B1 over 10 MB refused | | |
| B2 deck read | | |
| B5 first draft (seconds) | | |
| B6 approve, no send | | |
| C set-up saved | | |
| E import 9 / 1 dup / 1 empty / 1 bad email | | |
| F drafts | | |
| G replies x/7 | | |
| H pipeline + history | | |
| I tailoring | | |
| J ask deck | | |
