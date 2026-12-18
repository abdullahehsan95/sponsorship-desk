// Spreadsheet import for the Leads page: CSV, Excel (.xlsx / .xls) or pasted rows.
// Pure helpers first (no DOM, so they can be tested in Node), then the loader.

const IMPORT_FIELDS = {
  company: "Company",
  contact_name: "Contact name",
  first_name: "First name",
  last_name: "Last name",
  designation: "Designation",
  phone: "Phone",
  email: "Email",
  notes: "Notes",
  ignore: "Don't import",
};
const IMPORT_MAX_ROWS = 500;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;
// A cell that looks like one or more phone numbers ("0300-1234567", "+92 300 1234567 / 042 111 222 333",
// or Excel's "3.00123E+09" when it turned a number into scientific notation).
const PHONE_LIKE = /^(\+?[\d\s\-().]{9,18}([\/,;|]| or | and )?\s*)+$|^\d(\.\d+)?e\+\d+$/i;

// Guess what a column holds from its header. Order matters: "Contact email"
// must become email, "Company contact" must become contact_name, and so on.
function guessFieldFromHeader(header) {
  const h = String(header || "").toLowerCase().replace(/[^a-z0-9#@ ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!h) return null;
  if (/^(sr|s ?no|no|#|serial|sr ?#|sl)$/.test(h) || /^(sr|serial) ?(no|number|#)?$/.test(h)) return "ignore";
  // 18 Dec: lead-database exports (Apollo, LinkedIn, HubSpot) carry dozens of bookkeeping columns. These are never a
  // lead's details: the owner is the person who exported it, ids and statuses are the tool's own.
  if (/owner|id|ids?$|source|verified|confidence|catch ?all|email status|seniority|department|keyword|technolog|linkedin|twitter|facebook|url|employees|revenue|funding|address|street|city|state|country|postal|zip|last (contacted|activity)|created|updated|lists?$|sequence|^company name for emails$/.test(h)) return "ignore";
  if (/^first ?name$|^given name$/.test(h)) return "first_name";
  if (/^last ?name$|^surname$|^family name$/.test(h)) return "last_name";
  if (/e ?mail|@/.test(h)) return "email";
  if (/phone|mobile|cell|whats ?app|contact ?(no|number|#)|^ph\b|^tel|number/.test(h)) return "phone";
  if (/desig|title|role|position|post\b/.test(h)) return "designation";
  if (/note|remark|comment|status|history|follow/.test(h)) return "notes";
  if (/^industry$|^sector$|^category$|^website$|^web ?site$|^domain$/.test(h)) return "notes";
  if (/company|org|brand|sponsor|firm|business|organi[sz]ation|^name of (the )?(company|org)/.test(h)) return "company";
  if (/contact|poc|person|focal|spoc|^name$|full name|representative|rep\b/.test(h)) return "contact_name";
  return null;
}

// If a header says nothing useful, look at the values.
function guessFieldFromValues(values) {
  const v = values.map(x => String(x ?? "").trim()).filter(Boolean);
  if (!v.length) return "ignore";
  const share = re => v.filter(x => re.test(x)).length / v.length;
  if (share(EMAIL_RE) >= 0.6) return "email";
  if (share(PHONE_LIKE) >= 0.6) return "phone";
  if (share(/^\d{1,4}$/) >= 0.8) return "ignore";
  return null;
}

// Find the header row: the first of the top 10 rows where at least two cells
// look like known headers. Falls back to the first row with 2+ filled cells.
function findHeaderRow(rows) {
  const top = rows.slice(0, 10);
  for (let i = 0; i < top.length; i++) {
    const hits = (top[i] || []).filter(c => { const f = guessFieldFromHeader(c); return f && f !== "ignore"; }).length;
    if (hits >= 2) return i;
  }
  for (let i = 0; i < top.length; i++) if ((top[i] || []).filter(c => String(c ?? "").trim()).length >= 2) return i;
  return 0;
}

// A "header" row that holds an email or phone number is really data.
function looksLikeData(row) {
  return (row || []).some(c => EMAIL_RE.test(String(c ?? "").trim()) || PHONE_LIKE.test(String(c ?? "").trim()));
}

// Map every column to a field. Each field except notes/ignore is used once.
function guessMapping(headers, sampleRows) {
  const used = new Set();
  const mapping = headers.map((h, i) => {
    let f = guessFieldFromHeader(h);
    if (!f || (used.has(f) && !["notes", "ignore", "phone"].includes(f))) f = guessFieldFromValues(sampleRows.map(r => r[i]));
    // A wide export (more than 10 columns) keeps only what it recognises; a small hand-made sheet keeps the rest as notes.
    if (!f || (used.has(f) && !["notes", "ignore", "phone"].includes(f))) f = headers.length > 10 ? "ignore" : "notes";
    used.add(f);
    return f;
  });
  // No company column found: use the first column that isn't email/phone/ignore.
  if (!mapping.includes("company")) {
    const i = mapping.findIndex(f => ["contact_name", "notes"].includes(f));
    if (i >= 0) mapping[i] = "company";
  }
  return mapping;
}

// Pakistani numbers to +92 format; anything else is kept as typed.
function normalisePhone(p) {
  const raw = String(p ?? "").trim();
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (/^00/.test(d)) d = d.slice(2);                                // 0092 300 ...
  if (/^920\d{9,10}$/.test(d)) d = "92" + d.slice(3);               // +92 (0)300 ...
  if (/^03\d{9}$/.test(d)) return "+92 " + d.slice(1, 4) + " " + d.slice(4);
  if (/^923\d{9}$/.test(d)) return "+92 " + d.slice(2, 5) + " " + d.slice(5);
  if (/^3\d{9}$/.test(d)) return "+92 " + d.slice(0, 3) + " " + d.slice(3);
  if (/^0\d{9,10}$/.test(d)) return "+92 " + d.slice(1);           // landline, e.g. 042...
  if (/^92\d{9,10}$/.test(d)) return "+92 " + d.slice(2);
  return raw.slice(0, 40);
}

// Every number in a cell, or in several phone columns: "0300-1234567 / 0321-7654321" gives two.
// Returns { phones: [normalised...], warnings: [...] }.
function splitPhones(cells) {
  const phones = [], warnings = [];
  for (const cell of cells) {
    const text = String(cell ?? "").trim().replace(/^'+/, "");
    if (!text) continue;
    if (/^\d(\.\d+)?e\+\d+$/i.test(text)) { warnings.push("Excel turned a phone number into " + text + "; check the number"); continue; }
    for (let part of text.split(/\s*(?:[\/,;|\n]|\bor\b|\band\b)\s*/i)) {
      part = part.replace(/\s*(ext|extension|x)\.?\s*\d{1,5}\s*$/i, "");
      const digits = part.replace(/\D/g, "");
      if (digits.length < 7) continue;                                // stray extension or label
      const n = normalisePhone(part);
      if (n && !phones.includes(n)) phones.push(n);
    }
  }
  // Mobiles first: WhatsApp only works with a mobile number.
  const mobile = p => /^\+92 3\d{2} /.test(p);
  phones.sort((a, b) => mobile(b) - mobile(a));
  return { phones, warnings };
}

// Phone as Pakistanis type it ("0300 1234567"), for CSV export: Excel keeps it as text and the 0 stays.
function localPhone(p) {
  const d = String(p ?? "").replace(/\D/g, "");
  if (/^923\d{9}$/.test(d)) return "0" + d.slice(2, 5) + " " + d.slice(5);
  if (/^92\d{9,10}$/.test(d)) return "0" + d.slice(2);
  return p ? String(p) : "";
}

// Duplicate key for a company: no case, spacing, punctuation or "Pvt Ltd". Non-Latin names (e.g. Urdu) keep their
// letters, and a name that is only "Pakistan Ltd" falls back to itself instead of an empty key that matches everything.
const normCompany = s => {
  const t = String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return t.replace(/\b(pvt|private|ltd|limited|pakistan|pk|inc|co)\b\.?/g, "").replace(/[^\p{L}\p{N}]+/gu, "") || t.replace(/\s+/g, "");
};
// Placeholder cells that mean "empty" in exported sheets.
const EMPTY_CELL = /^(null|undefined|nan|n\/?a|none|nil|-+|—|\.)$/i;
const cellText = v => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return EMPTY_CELL.test(t) ? "" : t; };

// Turn sheet rows + mapping into lead rows, with a report of what was skipped.
// existing: company names already in the society's leads.
function buildLeadRows(rows, mapping, existing = []) {
  const seen = new Set(existing.map(normCompany));
  const out = [], skipped = { empty: 0, duplicate: [], badEmail: 0, tooMany: 0 };
  const col = f => mapping.indexOf(f);
  for (const r of rows) {
    const get = f => { const i = col(f); return i < 0 ? "" : cellText(r[i]); };
    const company = get("company");
    if (!company || company.length < 2) { if (r.some(c => String(c ?? "").trim())) skipped.empty++; continue; }
    const key = normCompany(company);
    if (seen.has(key)) { skipped.duplicate.push(company); continue; }
    if (out.length >= IMPORT_MAX_ROWS) { skipped.tooMany++; continue; }
    seen.add(key);
    let email = get("email").replace(/^mailto:/i, "").split(/[;,]/)[0].trim() || "";
    const notes = mapping.map((f, i) => f === "notes" && cellText(r[i]) ? String(r[i]).trim() : null).filter(Boolean);
    // A contact name made of separate first and last name columns; never an email address.
    let contactName = get("contact_name");
    if (!contactName || EMAIL_RE.test(contactName)) contactName = [get("first_name"), get("last_name")].filter(Boolean).join(" ");
    if (EMAIL_RE.test(contactName)) contactName = "";
    if (email && !EMAIL_RE.test(email)) { notes.push("Email in sheet looked wrong: " + email); email = ""; skipped.badEmail++; }
    const { phones, warnings } = splitPhones(mapping.map((f, i) => f === "phone" ? cellText(r[i]) : null));
    if (phones.length > 1) notes.push("Other numbers: " + phones.slice(1).join(", "));
    notes.push(...warnings);
    if (warnings.length) skipped.badPhone = (skipped.badPhone || 0) + 1;
    out.push({
      company: company.slice(0, 160),
      contact_name: contactName.replace(/^(mr|ms|mrs|dr)\.?\s+/i, "").slice(0, 120) || null,
      // A designation that only repeats the contact name is dropped (it would show as "John Doe (John Doe)").
      contact_designation: get("designation").toLowerCase() === contactName.toLowerCase() ? null : get("designation").slice(0, 120) || null,
      contact_phone: phones[0] || null,
      contact_email: email || null,
      notes: notes.join("; ").slice(0, 500) || null,
    });
  }
  return { rows: out, skipped };
}

// Rows as CSV text (for the template and the export).
function toCsv(rows) {
  const cell = v => { const s = String(v ?? ""); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"' : s; };
  return rows.map(r => r.map(cell).join(",")).join("\r\n");
}

// ---------------------------------------------------------------------
// Browser only: read a file into rows (array of arrays) with SheetJS,
// loaded the first time someone imports, so other pages stay light.
// ---------------------------------------------------------------------
let _xlsx;
// 15 Dec: the spreadsheet reader is served from this site (vendor/, SheetJS 0.18.5 from npm) because cdn.sheetjs.com
// failed to load on a test laptop and broke Excel import. The SheetJS CDN stays as a fallback.
const SHEETJS_SOURCES = ["vendor/xlsx.full.min.js", "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"];
function loadSheetJs() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  const tryLoad = i => new Promise((resolve, reject) => {
    if (i >= SHEETJS_SOURCES.length) return reject(new Error("Failed to fetch the spreadsheet reader"));
    const s = document.createElement("script");
    s.src = SHEETJS_SOURCES[i];
    s.onload = () => window.XLSX ? resolve(window.XLSX) : tryLoad(i + 1).then(resolve, reject);
    s.onerror = () => { s.remove(); tryLoad(i + 1).then(resolve, reject); };
    document.head.appendChild(s);
  });
  return _xlsx ||= tryLoad(0).catch(e => { _xlsx = null; throw e; });
}

async function readSheetFile(file) {
  if (file.size > 5 * 1024 * 1024) throw Object.assign(new Error("too big"), { friendly: "That file is over 5 MB. Save just the sheet with your companies and try again." });
  if (!/\.(csv|tsv|txt|xlsx|xls|ods)$/i.test(file.name)) throw Object.assign(new Error("type"), { friendly: "Use a CSV or Excel file (.csv, .xlsx or .xls). From Google Sheets: File > Download > CSV." });
  const XLSX = await loadSheetJs();
  const buf = await file.arrayBuffer();
  let wb;
  // CSV: keep every cell as typed, so 0300... keeps its 0 and long numbers aren't rounded.
  const isText = /\.(csv|tsv|txt)$/i.test(file.name);
  try { wb = XLSX.read(buf, { type: "array", cellDates: true, raw: isText }); }
  catch { throw Object.assign(new Error("parse"), { friendly: "We couldn't read that file. Open it, save it again as CSV or .xlsx, and retry." }); }
  // Use the first sheet that has at least two filled rows.
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "", blankrows: false });
    // Excel shows long numbers as "3.00123E+09"; take the exact stored number for those cells instead.
    const exact = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "", blankrows: false });
    rows.forEach((r, i) => r.forEach((c, j) => {
      const v = exact[i] && exact[i][j];
      if (typeof v === "number" && Number.isInteger(v) && Math.abs(v) >= 1e6) r[j] = String(v);
    }));
    if (rows.filter(r => r.some(c => String(c).trim())).length >= 2) return { rows, sheet: name, sheets: wb.SheetNames.length };
  }
  throw Object.assign(new Error("empty"), { friendly: "That file looks empty. Put one company per row with a header row on top." });
}

if (typeof module !== "undefined") module.exports = { splitPhones, localPhone, looksLikeData, guessFieldFromHeader, guessFieldFromValues, findHeaderRow, guessMapping, normalisePhone, buildLeadRows, toCsv, normCompany, cellText };
