// Shared helpers for every page.
const cfg = window.APP_CONFIG || {};
const configMissing =
  !cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR-PROJECT-REF") ||
  !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.includes("YOUR-ANON");

const sb = configMissing ? null : supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

// ---------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------

// Turn technical errors into messages a customer can act on (A9).
function friendlyError(err) {
  // P0-4: the 60 s cache is for display only. If the server says no (permission, not a member,
  // expired sign-in), the cached role/plan may be out of date, so drop it; the next page re-reads it.
  const raw = String((err && (err.serverMessage || err.message || err.error_description)) || err || "");
  if ((err && (err.status === 401 || err.status === 403 || err.code === "42501" || err.code === "PGRST301"))
      || /row-level security|permission denied|Only the (society )?president|PLAN_LIMIT|isn.t part of this society|not a member|Sign in first|JWT expired|invalid JWT|not authenticated/i.test(raw)) sdCacheClear();
  if (err && err.friendly) return err.friendly;
  const msg = (err && (err.message || err.error_description || String(err))) || "";
  if (msg.startsWith("PLAN_LIMIT: ")) return msg.replace("PLAN_LIMIT: ", "");
  if (/Invalid login credentials/i.test(msg)) return "That email and password don't match. Check them and try again.";
  if (/already registered|already been registered/i.test(msg)) return "An account with this email already exists. Sign in instead.";
  if (/Email not confirmed/i.test(msg)) return "Please confirm your email first: open the link we sent you, then sign in.";
  if (/invalid.*email|email.*invalid|validate email/i.test(msg)) return "That email address doesn't look right. Check for typos, like a full stop at the end.";
  if (/Password should be at least/i.test(msg)) return "Use a password of at least 8 characters.";
  if (/same.*password|different from the old/i.test(msg)) return "Choose a password different from your old one.";
  if (/rate limit|too many/i.test(msg)) return "Too many attempts in a short time. Wait a minute and try again.";
  if (/Failed to fetch|NetworkError|network|Load failed/i.test(msg)) return "We couldn't reach the server. Check your connection and try again.";
  if (/row-level security/i.test(msg)) return "You don't have permission to do that for this society.";
  if (/JWT expired|invalid JWT|not authenticated/i.test(msg)) return "Your sign-in has expired. Sign in again to continue.";
  if (/duplicate key/i.test(msg)) return "That's already saved.";
  if (/exceeded the maximum allowed size|Payload too large/i.test(msg)) return "That file is too large for our storage, so it was not uploaded. Make the PDF smaller and try again.";
  // Messages our own database functions raise are already written for customers.
  if (/^(Only |That |This |Hand |Sign in|Change the plan|A sent draft|You are already|Use "Make|Unknown plan)/.test(msg)) return msg;
  return "Something went wrong on our side. Please try again. If it keeps happening, tell us what you were doing.";
}

function show(el, text, kind = "error") {
  if (!el) return;
  el.textContent = text;
  el.className = "notice " + kind;
  el.hidden = !text;
  if (text && kind !== "ok" && el.scrollIntoView) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// Grey placeholder rows (P0-4) sit in a page's list until its data arrives. Rendering the list
// replaces them; if loading fails they are taken away so they don't shimmer forever.
function sdSkeletonDone() { document.querySelectorAll(".skel").forEach(e => e.remove()); }

// A message with a "Try again" button (A9).
function showRetry(el, text, retry, kind = "error") {
  sdSkeletonDone();
  show(el, text + " ", kind);
  const b = document.createElement("button");
  b.type = "button"; b.className = "btn small"; b.textContent = "Try again";
  b.onclick = () => { show(el, ""); retry(); };
  el.appendChild(b);
}

function guardConfig(el) {
  if (configMissing) {
    show(el, "The site isn't connected to its database yet. (Owner: fill in config.js.)");
    return false;
  }
  return true;
}

function setBusy(button, busy, label) {
  if (!button) return;
  button.disabled = busy;
  if (busy) { button.dataset.label = button.textContent; button.textContent = label || "Please wait…"; }
  else if (button.dataset.label) button.textContent = button.dataset.label;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------------------------------------------------------------------
// Dirty data (13 Dec audit). Imported sheets and old rows can hold "null", "undefined", "N/A", stray spaces
// or the same value twice (name = designation). These helpers are for DISPLAY and page logic only: they never
// write anything back.
// ---------------------------------------------------------------------
const SD_EMPTY = /^(null|undefined|nan|n\/?a|none|nil|-+|—|\.)$/i;
// A clean single-line string, or "" for empty / placeholder values.
function sdText(v) {
  if (v == null || typeof v === "object") return "";
  const t = String(v).replace(/\s+/g, " ").trim();
  return SD_EMPTY.test(t) ? "" : t;
}
// Joins the non-empty parts once each (case-insensitive), e.g. sdJoin(["John", "john ", null]) -> "John".
function sdJoin(parts, sep = " · ") {
  const seen = new Set(), out = [];
  for (const p of parts) {
    const t = sdText(p), k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out.join(sep);
}
// "Name (Designation)", without repeating a designation that is just the name again.
function sdPerson(name, designation) {
  const n = sdText(name), d = sdText(designation);
  if (!n) return "";
  return d && d.toLowerCase() !== n.toLowerCase() ? `${n} (${d})` : n;
}
// A copy of a lead (or the embedded leads(...) of a draft/reply) with its text fields cleaned for display.
function sdCleanLead(l) {
  if (!l || typeof l !== "object") return l;
  const c = Object.assign({}, l);
  c.company = sdText(l.company) || "Unnamed company";
  ["contact_name", "contact_designation", "contact_email", "contact_phone"].forEach(k => { if (k in l) c[k] = sdText(l[k]) || null; });
  if ("notes" in l) c.notes = l.notes == null || SD_EMPTY.test(String(l.notes).trim()) ? null : String(l.notes).trim() || null;
  if (c.contact_designation && c.contact_name && c.contact_designation.toLowerCase() === c.contact_name.toLowerCase()) c.contact_designation = null;
  return c;
}
// Company names compared without case, spacing, punctuation or "Pvt Ltd": "  ACME   Telecom (Pvt.) Ltd" = "Acme Telecom".
function sdCompanyKey(s) {
  const t = sdText(s).toLowerCase();
  const k = t.replace(/\b(pvt|private|ltd|limited|pakistan|pk|inc|co)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
  return k || t.replace(/\s+/g, "");
}

// Deep links (#lead-<id>, #d-<id>, #packages): the browser's own jump happens before the data has loaded, so pages
// call this once the item is on the page. Scrolls it into view, outlines it for a few seconds and moves focus there.
function sdFocusItem(el, { block = "center" } = {}) {
  if (!el) return false;
  el.classList.remove("deep-link"); void el.offsetWidth; el.classList.add("deep-link");
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  try { el.focus({ preventScroll: true }); } catch (e) { /* old browsers */ }
  if (el.scrollIntoView) el.scrollIntoView({ block });
  setTimeout(() => el.classList.remove("deep-link"), 4000);
  return true;
}

// One request at a time per key: a second click (or Enter) while the first call is still running is ignored,
// so a double-click can never start two AI runs or two inserts.
const SD_BUSY = new Set();
async function sdOnce(key, fn) {
  if (SD_BUSY.has(key)) return undefined;
  SD_BUSY.add(key);
  try { return await fn(); } finally { SD_BUSY.delete(key); }
}

// Long text (reply snippets, mail bodies, Ask-your-deck answers) clamped to a few lines with "Show more / Show less",
// the same pattern as the lead notes. Markup: sdClampHtml(text, id). Call sdFitClamps(root) after rendering.
function sdClampHtml(text, id, { lines = 3, cls = "" } = {}) {
  return `<div class="sd-clamp"><div class="clamp-text${cls ? " " + cls : ""}" id="${id}" style="--clamp:${lines}">${escapeHtml(text)}</div>` +
    `<button type="button" class="linklike clamp-toggle" data-clamp="${id}" aria-controls="${id}" aria-expanded="false" hidden>Show more</button></div>`;
}
function sdFitClamps(root = document) {
  root.querySelectorAll(".clamp-text").forEach(el => {
    const btn = el.parentElement.querySelector(".clamp-toggle");
    if (!btn) return;
    if (el.classList.contains("open")) { btn.hidden = false; return; }
    btn.hidden = el.clientHeight ? el.scrollHeight <= el.clientHeight + 2 : el.textContent.length <= 180;
  });
}
if (typeof document !== "undefined") {
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-clamp]");
    if (!b) return;
    const el = document.getElementById(b.dataset.clamp); if (!el) return;
    const open = el.classList.toggle("open");
    b.textContent = open ? "Show less" : "Show more";
    b.setAttribute("aria-expanded", String(open));
  });
  let sdClampTimer;
  window.addEventListener("resize", () => { clearTimeout(sdClampTimer); sdClampTimer = setTimeout(() => sdFitClamps(), 150); });
}

// Unsaved typing in a few important fields (About your society) is kept in this browser until it is saved,
// so a refresh or a failed save never wipes it. sdKeepDraft(key, { name: input, ... }) -> { restore(), clear() }.
// Fields are stored by name, so two pages that edit the same thing (Set-up and the quick start) share one draft.
function sdKeepDraft(key, fields) {
  const list = Object.entries(fields).filter(([, el]) => el);
  const read = () => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; } };
  const write = () => { try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(list.map(([n, el]) => [n, el.value])))); } catch (e) { /* storage full */ } };
  list.forEach(([, el]) => el.addEventListener(el.tagName === "SELECT" ? "change" : "input", write));
  return {
    // Puts back unsaved values. Returns true if anything was restored.
    restore() {
      const d = read(); if (!d) return false; let any = false;
      list.forEach(([n, el]) => { if (typeof d[n] === "string" && d[n] !== el.value) { el.value = d[n]; any = true; } });
      return any;
    },
    clear() { try { localStorage.removeItem(key); } catch (e) {} },
  };
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text; document.body.appendChild(t); t.select();
    document.execCommand("copy"); t.remove();
  }
  if (button) { const old = button.textContent; button.textContent = "Copied"; setTimeout(() => button.textContent = old, 1500); }
}

// ---------------------------------------------------------------------
// Formatting and fixed vocabulary
// ---------------------------------------------------------------------

const rs = n => n == null || n === "" || !isFinite(Number(n)) ? "" : "Rs " + Number(n).toLocaleString("en-PK");
const fmtDate = d => d ? new Date(String(d).length === 10 ? d + "T00:00:00" : d)
  .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
const fmtDateTime = d => d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";

const LEAD_STATUS = {
  new: "New", contacted: "Contacted", interested: "Interested",
  wants_call: "Wants a call", needs_human: "Needs a human", declined: "Declined",
};
const REPLY_LABEL = { interested: "Interested", declined: "Declined", wants_call: "Wants a call", needs_human: "Needs a human" };
const DRAFT_STATUS = { pending: "Waiting for approval", approved: "Approved", rejected: "Rejected", sent: "Sent", sending: "Sending…", send_unknown: "Needs a check" };
// New AI outputs (10 Dec): message types, languages and the reply reader's stage / sentiment.
const MESSAGE_TYPE = { first_pitch: "First pitch", follow_up: "Follow-up", thank_you: "Thank-you", renewal: "Renewal (sponsored before)", in_kind: "In-kind ask (food, products, venue)" };
const LANGUAGE_LABEL = { english: "English", roman_urdu: "Roman Urdu", mixed: "English + Roman Urdu", urdu: "Urdu (اردو)" };
const STAGE_LABEL = { ready_to_sponsor: "Ready to sponsor", needs_info: "Wants more info", wants_call: "Wants a call", not_now: "Not now", declined: "Declined", redirected: "Sent us to someone else", needs_human: "Needs a human" };
// Stage colours reuse the existing pill colours, so both themes work.
const STAGE_PILL = { ready_to_sponsor: "interested", needs_info: "contacted", wants_call: "wants_call", not_now: "", declined: "declined", redirected: "contacted", needs_human: "needs_human" };
const SENTIMENT_LABEL = { positive: "Positive tone", neutral: "Neutral tone", negative: "Negative tone" };
// A link the AI suggests is only used if it points at one of our own pages (e.g. "deck.html#packages").
const safePageLink = href => typeof href === "string" && /^[a-z0-9_-]+\.html(#[a-z0-9_-]+)?$/i.test(href) ? href : null;
// Rule codes from the reply reader, in plain words.
function ruleText(r) {
  const s = String(r || "");
  if (s.startsWith("R1")) return "It looked suspicious (spam, a link, bank details or instructions to the AI), so a person must read it.";
  if (s.startsWith("R2")) return "The AI wasn't sure enough (" + (s.match(/\d+%/) || ["low"])[0] + " confident), so a person should check it.";
  if (s.startsWith("R3")) return "The label and the stage the AI picked didn't agree, so a person should check it.";
  if (s.startsWith("R4")) return "It said no but named an amount, so a person should check it.";
  return s;
}
const ROLE_LABEL = { president: "President", approver: "Approver", member: "Member" };
const WORKFLOW_LABEL = {
  draft_outreach: "AI drafting", index_deck: "Reading your document", classify_reply: "Reading the reply",
  setup_society: "Set-up analysis", ask_deck: "Ask your deck", send_email: "Email sending", read_inbox: "Reading the desk inbox", digest: "Weekly digest",
};

const canApprove = society => !!society && (society.role === "president" || society.role === "approver");
const isPresident = society => !!society && society.role === "president";

// ---------------------------------------------------------------------
// Session and society
// ---------------------------------------------------------------------

async function currentSession() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session;
}

async function requireSession() {
  const session = await currentSession();
  if (!session) {
    const back = location.pathname.split("/").pop() + location.search;
    location.href = "signin.html" + (back && !back.startsWith("app.html") ? "?next=" + encodeURIComponent(back) : "");
    return null;
  }
  return session;
}

// ---- Short-lived cache (P0-4, 10 Dec) ----
// Membership, role, plan usage and the admin flag are re-read on every tab change, which made each
// page wait for 3 to 4 round trips before showing anything. They are now kept for 60 seconds in
// sessionStorage (this browser tab only), keyed by the signed-in user. The database still checks
// every read and write (RLS), so a stale cache can only show an old label, never grant access.
// Cleared on sign-out and after anything that changes the team, role or plan (sdCacheClear).
const SD_CACHE_TTL = 60 * 1000;
const sdCacheKey = uid => "sd-cache:" + uid;
function sdCacheGet(uid) {
  try {
    const c = JSON.parse(sessionStorage.getItem(sdCacheKey(uid)) || "null");
    return c && Date.now() - c.at < SD_CACHE_TTL ? c : null;
  } catch { return null; }
}
function sdCacheSet(uid, patch) {
  if (!uid) return;
  try {
    const now = sdCacheGet(uid) || { at: Date.now() };
    sessionStorage.setItem(sdCacheKey(uid), JSON.stringify({ ...now, ...patch }));
  } catch { /* storage full or blocked: just don't cache */ }
}
function sdCacheClear() {
  try { Object.keys(sessionStorage).filter(k => k.startsWith("sd-cache:")).forEach(k => sessionStorage.removeItem(k)); } catch { /* ignore */ }
}
let CURRENT_UID = null;

async function fetchMembership(user) {
  const q = cols => sb.from("members").select(`role, societies(${cols})`).eq("user_id", user.id).limit(1);
  let { data, error } = await q("id, name, plan, university, join_code, contact_email");
  // Until the 11 December migration adds contact_email, read the society without it.
  if (error && /contact_email/.test(error.message || "")) ({ data, error } = await q("id, name, plan, university, join_code"));
  if (error) throw error;
  if (data.length && data[0].societies) return { ...data[0].societies, role: data[0].role };
  return null;
}

// Returns the signed-in user's society. On first sign-in, joins with the code
// or creates the society named at sign-up (the database makes the creator its president).
async function getMySociety(user) {
  const existing = await fetchMembership(user);
  if (existing) return existing;

  const meta = user.user_metadata || {};
  if (meta.join_code) {
    const { error } = await sb.rpc("join_society", { code: meta.join_code });
    // A wrong code shouldn't trap the person: the desk shows the error with join/create options.
    if (error) { window.JOIN_ERROR = friendlyError(error); return null; }
    return fetchMembership(user);
  }
  const name = meta.society_name || "";
  if (!name.trim()) return null;
  return createSociety(name, meta.society_email);
}

async function createSociety(name, contactEmail) {
  const row = { name: name.trim() };
  const ce = String(contactEmail || "").trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(ce)) row.contact_email = ce;
  let { data: created, error } = await sb.from("societies").insert(row).select().single();
  // The society's email is optional: if the database refuses it, create the society without it.
  if (error && row.contact_email) ({ data: created, error } = await sb.from("societies").insert({ name: row.name }).select().single());
  if (error) throw error;
  sdCacheClear();
  return { ...created, role: "president" };
}

async function signOut() {
  sdCacheClear();
  if (sb) await sb.auth.signOut();
  location.href = "index.html";
}

// ---------------------------------------------------------------------
// App shell: top bar, plan usage on every page, page tabs
// ---------------------------------------------------------------------

// 12 Dec: 5 main tabs, each with an icon. Every main tab has a pill row under it with its pages and 1-2 shortcuts.
// Every page keeps its own address, so every old link still works.
const ICON = {
  desk: '<path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  leads: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  approvals: '<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  replies: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  deck: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8M7 8h6M7 11h4"/>',
};
const icon = k => `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
const NAV = [
  { key: "desk", label: "Desk", pages: [["app.html", "Overview"], ["setup.html", "Society profile"], ["team.html", "Team"], ["plan.html", "Plan"], ["history.html", "History"]],
    actions: [["leads.html#company", "+ Add lead"], ["deck-builder.html", "Make a deck"]] },
  { key: "leads", label: "Leads", pages: [["leads.html", "Leads"], ["contacts.html", "Contacts"]],
    actions: [["leads.html#company", "+ Add lead"], ["deck-builder.html", "Make a deck"]] },
  { key: "approvals", label: "Approvals", pages: [["approvals.html", "Approval queue"]],
    actions: [["leads.html", "Draft from Leads"], ["reply.html", "Paste a reply"]] },
  { key: "replies", label: "Replies", pages: [["reply.html", "Paste a reply"], ["pipeline.html", "Pipeline"], ["mail.html", "Mail record"]],
    actions: [["reply.html", "+ Paste a reply"]] },
  { key: "deck", label: "Deck", pages: [["deck-builder.html", "Make a deck"], ["deck.html", "Files & packages"]],
    actions: [["setup.html", "Edit profile"], ["deck.html#packages", "Edit packages"]] },
];
// The account menu keeps the society pages too. Admin is added for owners only, after the database check.
const MENU_PAGES = [["setup.html", "Society profile"], ["team.html", "Team"], ["plan.html", "Plan and usage"], ["history.html", "History"]];

// Count badges on the main tabs. Pages that already load the numbers call navBadge(); the last value is kept for
// this browser tab, so the badge also shows on other pages. No extra database calls.
function navBadge(key, n) {
  if (CURRENT_UID) { const b = Object.assign({}, (sdCacheGet(CURRENT_UID) || {}).badges); b[key] = n; sdCacheSet(CURRENT_UID, { badges: b }); }
  const el = document.querySelector(`#tabs [data-key="${key}"] .nav-badge`);
  if (el) { el.textContent = n > 99 ? "99+" : String(n); el.hidden = !(n > 0); }
}
const BADGE_TITLE = { approvals: "drafts waiting for approval", replies: "leads that need a human" };

function renderShell(session, society) {
  const shell = document.getElementById("shell");
  if (!shell) return;
  const here = location.pathname.split("/").pop() || "app.html";
  const cur = h => h === here ? ' aria-current="page"' : "";
  const group = NAV.find(g => g.pages.some(([h]) => h === here)) || (here === "admin.html" ? NAV[0] : null);
  const badges = (CURRENT_UID && (sdCacheGet(CURRENT_UID) || {}).badges) || {};
  const tabs = society ? NAV.map(g => {
    const n = badges[g.key] || 0;
    return `<a href="${g.pages[0][0]}" data-key="${g.key}"${g === group ? ' aria-current="page"' : ""}>${icon(g.key)}<span>${g.label}</span>` +
      (BADGE_TITLE[g.key] ? `<span class="nav-badge" title="${BADGE_TITLE[g.key]}"${n > 0 ? "" : " hidden"}>${n > 99 ? "99+" : n}</span>` : "") + `</a>`;
  }).join("") : "";
  const acts = group ? group.actions.filter(([h]) => h.split("#")[0] !== here || h.includes("#")) : [];
  const sub = society && group ? `<nav class="subtabs" aria-label="${escapeHtml(group.label)} pages"><div class="wrap subtabs-inner">
      <div class="subtabs-pills" id="subtabs">${group.pages.map(([h, l]) => `<a href="${h}"${cur(h)}>${escapeHtml(l)}</a>`).join("")}</div>
      ${acts.length ? `<div class="subtabs-actions">${acts.map(([h, l], i) => `<a class="btn small${i ? " ghost" : ""}" href="${h}">${escapeHtml(l)}</a>`).join("")}</div>` : ""}
    </div></nav>` : "";
  shell.className = "top app-top";
  shell.innerHTML = `
    <div class="wrap bar">
      <div class="bar-left">
        <a class="logo" href="app.html" aria-label="Sponsorship Desk"><em class="lw">Sponsorship</em> <span>Desk</span></a>
        ${society ? `<a class="society-pill" href="setup.html" title="Your society profile"><span class="sp-name">${escapeHtml(society.name)}</span>${ROLE_LABEL[society.role] ? `<b>${ROLE_LABEL[society.role]}</b>` : ""}</a>` : ""}
      </div>
      <div class="bar-right">
        <a class="usage-pill" id="usage-pill" href="plan.html" hidden></a>
        <details class="account${here === "admin.html" || MENU_PAGES.some(([h]) => h === here) ? " here" : ""}">
          <summary aria-label="Account and society menu">${escapeHtml((session.user.email || "?")[0].toUpperCase())}</summary>
          <div class="account-menu">
            <div class="hint">${escapeHtml(session.user.email)}</div>
            ${society ? `<div class="hint">${escapeHtml(society.name)} · ${ROLE_LABEL[society.role] || ""}</div>
            <div class="menu-links" id="menu-links">${MENU_PAGES.map(([h, l]) => `<a href="${h}"${cur(h)}>${l}</a>`).join("")}</div>` : ""}
            <div class="menu-links">
              <a href="tour.html">How it works</a>
              <a href="reset.html">Change password</a>
              <button type="button" class="linklike" id="signout">Sign out</button>
            </div>
          </div>
        </details>
      </div>
    </div>
    ${tabs ? `<nav class="tabs" aria-label="Pages"><div class="wrap tabs-inner" id="tabs">${tabs}</div></nav>` : ""}${sub}`;
  document.getElementById("signout").addEventListener("click", signOut);
  if (window.addThemeToggle) window.addThemeToggle(shell.querySelector(".bar-right"));
  const current = shell.querySelector('#subtabs [aria-current="page"]');
  if (current && current.scrollIntoView) current.scrollIntoView({ inline: "center", block: "nearest" });
  window.scrollTo(0, 0);
  // Owners also get the admin page: in the account menu, and as a Desk pill.
  const cached = CURRENT_UID && sdCacheGet(CURRENT_UID);
  const adminCheck = cached && typeof cached.admin === "boolean" ? Promise.resolve({ data: cached.admin })
    : sb.rpc("is_admin").then(r => { if (!r.error) sdCacheSet(CURRENT_UID, { admin: r.data === true }); return r; });
  adminCheck.then(({ data }) => {
    if (data !== true) return;
    const link = `<a href="admin.html"${cur("admin.html")}>Admin</a>`;
    const menu = document.getElementById("menu-links");
    if (menu) menu.insertAdjacentHTML("beforeend", link);
    const subs = document.getElementById("subtabs");
    if (subs && group === NAV[0]) subs.insertAdjacentHTML("beforeend", link);
  });
}

let USAGE = null;
async function refreshUsage(society) {
  const { data, error } = await sb.rpc("society_usage", { sid: society.id });
  if (error || !data || !data.length) return USAGE;
  USAGE = data[0];
  sdCacheSet(CURRENT_UID, { usage: USAGE });
  paintUsage();
  return USAGE;
}
function paintUsage() {
  if (!USAGE) return;
  const pill = document.getElementById("usage-pill");
  if (pill) {
    pill.hidden = false;
    pill.innerHTML = USAGE.plan === "free"
      ? `Free · <span class="u-ev">${USAGE.events_count}/${USAGE.event_limit} event · </span>${USAGE.drafts_this_month}/${USAGE.draft_limit} drafts`
      : `Pro · ${USAGE.drafts_this_month} drafts<span class="u-ev"> this month</span>`;
    pill.title = "Your plan and this month's usage. Tap to see plans.";
    pill.classList.toggle("full", USAGE.plan === "free" && USAGE.drafts_this_month >= USAGE.draft_limit);
  }
}

// Every signed-in page starts here. Returns { session, user, society, usage } or null.
async function boot({ allowNoSociety = false } = {}) {
  const msg = document.getElementById("msg");
  const loading = document.getElementById("loading");
  const done = () => { if (loading) loading.hidden = true; };
  if (!guardConfig(msg)) { done(); return null; }
  const session = await requireSession();
  if (!session) return null;
  CURRENT_UID = session.user.id;
  const cached = sdCacheGet(CURRENT_UID);
  let society;
  try {
    if (cached && cached.society) society = cached.society;
    else {
      society = await getMySociety(session.user);
      if (society) sdCacheSet(CURRENT_UID, { at: Date.now(), society });
    }
  } catch (err) {
    done();
    renderShell(session, null);
    showRetry(msg, friendlyError(err), () => location.reload());
    return null;
  }
  if (!society && !allowNoSociety) { location.href = "app.html"; return null; }
  renderShell(session, society);
  // The usage pill no longer holds the page back: show the last known numbers straight away and
  // refresh them in the background. Pages that need exact numbers await ctx.usageReady.
  if (society && cached && cached.usage) { USAGE = cached.usage; paintUsage(); }
  const usageReady = society ? refreshUsage(society) : Promise.resolve(null);
  done();
  const page = document.getElementById("page");
  if (page) page.hidden = false;
  return { session, user: session.user, society, usage: USAGE, usageReady };
}

// ---------------------------------------------------------------------
// n8n workflows (A5, A9)
// ---------------------------------------------------------------------

// Log a failure the customer saw, so it shows on the admin page.
async function logFailure(workflow, society, error) {
  try {
    const { data } = await sb.auth.getUser();
    if (!data.user || !society) return;
    await sb.from("ai_runs").insert({
      society_id: society.id, user_id: data.user.id, workflow,
      status: "failed", error: String(error).slice(0, 500),
    });
  } catch { /* logging must never break the page */ }
}

// WhatsApp drafts have no subject (email drafts always do).
// Newer columns (added by a later migration): read without them if that migration hasn't run yet.
async function selectWithFallback(table, full, basic, build) {
  let r = await build(sb.from(table).select(full));
  if (r.error && /column|relationship|schema cache/i.test(r.error.message || "")) r = await build(sb.from(table).select(basic));
  return r;
}

// True for a Pakistani mobile (the kind WhatsApp works with).
function isMobile(phone) { return /^(\+?92|0)?3\d{9}$/.test(String(phone || "").replace(/\D/g, "").replace(/^0092/, "92")); }

function isWhatsApp(draft) { return draft.channel ? draft.channel === "whatsapp" : !draft.subject; }

// wa.me link that opens a chat with the text filled in. Pakistani numbers like 0300 1234567 become 92300...
// With no number, WhatsApp asks which chat to use.
function waLink(phone, text) {
  let n = String(phone || "").replace(/\D/g, "");
  if (n.startsWith("00")) n = n.slice(2);
  if (/^03\d{9}$/.test(n)) n = "92" + n.slice(1);
  if (/^3\d{9}$/.test(n)) n = "92" + n;
  return `https://wa.me/${n.length >= 10 ? n : ""}?text=${encodeURIComponent(text || "")}`;
}

// POST to an n8n webhook with the user's sign-in token. Returns the JSON reply.
// Throws an error whose .friendly is safe to show the customer.
// OI-1: every draft request carries what the society told us about itself (type + one line), from the quick start
// or Set-up, so drafts from the Leads page get it too. Workflow 1 prefers the saved profile and uses this as a fallback.
function withSocietyAbout(name, payload, society) {
  if (name !== "draft_outreach" || (payload && payload.society_about)) return payload;
  try {
    const l = JSON.parse(localStorage.getItem("sd-about:" + society.id) || "null");
    if (l && (l.society_type || l.about)) return Object.assign({}, payload, { society_about: { type: l.society_type || null, about: l.about || null } });
  } catch (e) {}
  return payload;
}

async function callWorkflow(name, payload, society, { timeoutMs = 90000 } = {}) {
  const label = WORKFLOW_LABEL[name] || "The AI";
  const url = (cfg.N8N || {})[name];
  // status: the HTTP status n8n answered with; noResponse: we never got an answer (network or timeout),
  // so we can't know whether the workflow did its job.
  const fail = (friendly, technical, log = true, extra = {}) => {
    if (log) logFailure(name, society, technical);
    const e = new Error(technical); e.friendly = friendly; Object.assign(e, extra); throw e;
  };
  if (!url) fail(`${label} isn't switched on yet. Your work is saved, so try again later.`, "Webhook address not set in config.js");

  const { data } = await sb.auth.getSession();
  const token = data.session && data.session.access_token;
  if (!token) fail("Your sign-in has expired. Sign in again to continue.", "No session", false);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ society_id: society.id, ...withSocietyAbout(name, payload, society) }),
      signal: ctrl.signal,
    });
  } catch (err) {
    fail(err.name === "AbortError"
      ? `${label} is taking too long. Nothing was lost. Try again in a minute.`
      : `We couldn't reach ${label.toLowerCase()} right now. Nothing was lost. Try again in a minute.`, String(err), true, { noResponse: true });
  } finally {
    clearTimeout(timer);
  }

  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (Array.isArray(body)) body = body[0] || null;   // n8n sometimes wraps replies in a list
  if (!res.ok || (body && body.ok === false)) {
    const m = body && (body.error || body.message);
    // n8n logs its own failures and says so with logged: true.
    const alreadyLogged = !!(body && body.logged === true);
    if (res.status === 401 || res.status === 403) fail("Your sign-in has expired. Sign in again to continue.", `HTTP ${res.status}`, !alreadyLogged, { status: res.status });
    if (m && String(m).startsWith("PLAN_LIMIT: ")) fail(String(m).replace("PLAN_LIMIT: ", ""), m, false, { status: res.status });
    // Only short, human sentences are shown as they are; stack traces and code errors get the plain message.
    const technical = /\b(Error|Exception|TypeError|ReferenceError|SyntaxError|ECONN\w*|ETIMEDOUT|stack|undefined|null|NaN)\b|\bat \S+:\d+|[{}<>]|^\s*\w+_\w+\s*$/.test(String(m || ""));
    fail(m && String(m).length < 200 && !technical ? String(m) : `${label} had a problem. Nothing was lost. Try again in a minute.`,
         `HTTP ${res.status}: ${m || "no message"}`, !alreadyLogged,
         // outcome/ref: workflow 7 (P0-8) says whether an email was definitely not sent, or may have gone out.
         { status: res.status, serverMessage: m ? String(m) : "", outcome: body && typeof body.outcome === "string" ? body.outcome : "", ref: body && typeof body.ref === "string" ? body.ref : "",
           failureCategory: body && typeof body.failure_category === "string" ? body.failure_category : "" });
  }
  if (!body) fail(`${label} sent back an empty answer. Try again.`, `HTTP ${res.status}: empty or non-JSON body`);
  return body;
}

// Load this society's events into a <select>. Returns the list.
async function loadEventOptions(select, society, { includeNone = true } = {}) {
  const { data, error } = await sb.from("events").select("id, name").eq("society_id", society.id)
    .order("created_at", { ascending: false });
  if (error) throw error;
  select.innerHTML = (includeNone ? '<option value="">No specific event</option>' : "") +
    data.map(e => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join("");
  if (data.length === 1) select.value = data[0].id;
  return data;
}

// "Show" buttons next to password fields: <button data-toggle-pw="password-input-id">.
function wirePasswordToggles() {
  document.querySelectorAll("[data-toggle-pw]").forEach(b => {
    const input = document.getElementById(b.dataset.togglePw);
    b.addEventListener("click", () => {
      const showIt = input.type === "password";
      input.type = showIt ? "text" : "password";
      b.textContent = showIt ? "Hide" : "Show";
      b.setAttribute("aria-pressed", String(showIt));
    });
  });
}

// ---------------------------------------------------------------------
// File uploads (private folder per society) and indexing (B8, workflow 2)
// ---------------------------------------------------------------------

const UPLOAD_TYPES = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "text/plain": "text",
};
const UPLOAD_EXT = /\.(pdf|docx|pptx|txt)$/i;
const FILE_KIND = { deck: "Sponsorship deck", package: "Sponsorship packages", past_email: "Past email or letter", event_doc: "Event document", other: "Other" };
// Upload limit in MB (config.js UPLOAD_MAX_MB, default 10). OI-1: the message must say clearly that nothing was uploaded.
const UPLOAD_MAX_MB = Number((window.APP_CONFIG || {}).UPLOAD_MAX_MB) || 10;
const COMPRESS_TIP = "To make a PDF smaller: in PowerPoint or Word use File > Export > PDF and choose \"Minimum size\"; on a Mac open it in Preview > File > Export > Quartz Filter \"Reduce File Size\"; or use any free online PDF compressor.";

// Uploads one file and records it. Returns the uploaded_files row. Throws friendly errors.
// Every error thrown here means the file was NOT uploaded (err.stage = "upload"), so callers can say so plainly.
// opts.readable: refuse PowerPoint up front, because workflow 2 can't read it yet (OI-3).
async function uploadFile(society, file, kind, opts = {}) {
  const bad = m => { const e = new Error(m); e.friendly = m; e.stage = "upload"; return e; };
  if (!UPLOAD_EXT.test(file.name) && !UPLOAD_TYPES[file.type]) throw bad(`"${file.name}" isn't a PDF, Word, PowerPoint or text file.`);
  if (opts.readable && /\.pptx$/i.test(file.name)) throw bad(`The AI can't read PowerPoint files yet, so "${file.name}" was not uploaded. In PowerPoint use File > Save As > PDF, then upload the PDF.`);
  if (file.size > UPLOAD_MAX_MB * 1024 * 1024) throw bad(`"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB, over the ${UPLOAD_MAX_MB} MB limit, so it was not uploaded. ${COMPRESS_TIP}`);
  if (file.size === 0) throw bad(`"${file.name}" is empty, so it was not uploaded.`);
  const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
  const path = `${society.id}/${Date.now()}-${safe}`;
  const up = await sb.storage.from("society-files").upload(path, file, { contentType: file.type || undefined, upsert: false });
  if (up.error) { up.error.stage = "upload"; throw up.error; }
  const { data, error } = await sb.from("uploaded_files")
    .insert({ society_id: society.id, storage_path: path, file_name: file.name, kind })
    .select().single();
  if (error) { error.stage = "upload"; throw error; }
  return data;
}

// What kind of society this is (OI-1). Stored in society_profile.society_type (migration 20261216).
const SOCIETY_TYPES = {
  arts_culture: "Arts and culture", business_finance: "Business and finance", community_service: "Community service and welfare",
  debating_literary: "Debating and literary", film_media: "Film and media", music_performing: "Music, dance and drama",
  religious: "Religious", science_tech: "Science and technology", sports: "Sports", other: "Other",
};
const PROFILE_NEW_FIELDS = ["society_type", "about"];

// Saves the society profile. Before migration 20261216 runs, the database has no society_type / about columns:
// then the rest of the profile is saved without them, and { saved_about: false } tells the caller.
async function saveProfile(row) {
  let { error } = await sb.from("society_profile").upsert(row);
  if (!error) return { saved_about: true };
  const missingCol = error.code === "PGRST204" || error.code === "42703" || /society_type|about/.test(String(error.message || ""));
  if (!missingCol) throw error;
  const rest = Object.assign({}, row);
  PROFILE_NEW_FIELDS.forEach(k => delete rest[k]);
  ({ error } = await sb.from("society_profile").upsert(rest));
  if (error) throw error;
  return { saved_about: false };
}

// Asks n8n to read a stored file into the knowledge base. Throws friendly errors.
function indexFile(society, row) {
  return callWorkflow("index_deck", {
    file_id: row.id, storage_path: row.storage_path, file_name: row.file_name, kind: row.kind,
  }, society, { timeoutMs: 180000 });
}

// ---------------------------------------------------------------------
// In-site dialog and toast (P0-2, 10 Dec). Replace the browser's confirm() and alert(), which block the
// page, look broken on phones and can't be styled. All text is set with textContent, never as HTML.
// ---------------------------------------------------------------------

// sdConfirm({ title, message, confirmLabel, cancelLabel, danger }) -> Promise<boolean>
// Esc, the Cancel button and a click outside all mean "no". Focus stays inside while it is open and goes
// back to where it was afterwards. For a destructive action (danger: true) focus starts on Cancel.
let sdOpenDialog = null;
function sdConfirm({ title = "Are you sure?", message = "", confirmLabel = "Yes", cancelLabel = "Cancel", danger = false } = {}) {
  if (sdOpenDialog) sdOpenDialog(false);           // only one dialog at a time
  return new Promise(resolve => {
    const before = document.activeElement;
    const back = document.createElement("div");
    back.className = "sd-modal-back";
    const box = document.createElement("div");
    box.className = "sd-modal";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    const id = "sdm-" + Date.now();
    const h = document.createElement("h2"); h.id = id + "-t"; h.textContent = title;
    const p = document.createElement("p"); p.id = id + "-m"; p.textContent = message;
    box.setAttribute("aria-labelledby", h.id);
    if (message) box.setAttribute("aria-describedby", p.id);
    const row = document.createElement("div"); row.className = "btn-row";
    const yes = document.createElement("button"); yes.type = "button"; yes.className = "btn" + (danger ? " danger-solid" : ""); yes.textContent = confirmLabel; yes.dataset.sd = "yes";
    const no = document.createElement("button"); no.type = "button"; no.className = "btn ghost"; no.textContent = cancelLabel; no.dataset.sd = "no";
    row.append(yes, no);
    box.append(h);
    if (message) box.append(p);
    box.append(row);
    back.append(box);
    document.body.append(back);
    document.body.classList.add("sd-modal-open");
    const done = answer => {
      if (sdOpenDialog !== done) return;
      sdOpenDialog = null;
      document.removeEventListener("keydown", onKey, true);
      back.remove();
      document.body.classList.remove("sd-modal-open");
      if (before && before.focus && document.contains(before)) before.focus();
      resolve(answer);
    };
    const onKey = e => {
      if (e.key === "Escape") { e.preventDefault(); done(false); }
      if (e.key === "Tab") {                       // keep focus on the two buttons
        e.preventDefault();
        (document.activeElement === yes ? no : yes).focus();
      }
    };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    back.addEventListener("click", e => { if (e.target === back) done(false); });
    document.addEventListener("keydown", onKey, true);
    sdOpenDialog = done;
    (danger ? no : yes).focus();
  });
}

// sdToast(text, kind = "ok" | "warn" | "error", { timeout }) : a short note at the bottom of the screen
// that doesn't block anything. Screen readers announce it.
function sdToast(text, kind = "ok", { timeout = kind === "error" ? 9000 : 6000 } = {}) {
  let wrap = document.getElementById("sd-toasts");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.id = "sd-toasts"; wrap.className = "sd-toasts";
    wrap.setAttribute("role", "status"); wrap.setAttribute("aria-live", "polite");
    document.body.append(wrap);
  }
  const t = document.createElement("div");
  t.className = "sd-toast notice " + kind;
  const span = document.createElement("span"); span.textContent = text;
  const x = document.createElement("button"); x.type = "button"; x.className = "sd-toast-x"; x.setAttribute("aria-label", "Dismiss"); x.textContent = "×";
  x.onclick = () => t.remove();
  t.append(span, x);
  wrap.append(t);
  if (timeout) setTimeout(() => t.remove(), timeout);
  return t;
}
