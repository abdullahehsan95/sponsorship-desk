# Browser tests

Run each with `node tests/browser/<file> [site dir] [screenshot dir]` (Playwright from the global npm root).

- `audit_test.js` (13 Dec): site-wide edge cases. Dirty fields, 375 px layout, light/dark contrast (pages, dialog, toasts), deep links, duplicate leads, double-clicks, failed saves, stale badges, About persistence, long-text clamps, `/api/deck-tailor` parsing and errors, print-to-PDF for all 3 themes in 6- and 8-slide mode.
- `scroll_test.js` (16 Dec): "See how it works" page scrolls freely, its menu stays pinned and its links land below it; header logo clear of the buttons at 320/360/390 px; landing feature arrows stop at the ends; landing section links land under the header.
- `lead_card_test.js`, `nav_test.js`, `deck_builder_test.js`, `deck_upgrade_test.js`, `qs_test.js` (needs `/tmp/shots/mock-supabase.js`), `shoot.js` (screenshots).
- Node/jsdom: `node tests/t_phone.js $PWD/import.js`, `node tests/ui_setup.js .`, `node tests/ui_test2.js .` (need `jsdom`).
