// POST /api/deck-tailor  (12 Dec, "Research & Tailor Slides" on Make a deck)
//
// Read-only helper. It asks the course's OpenAI-compatible model for sponsor-fit notes about one company and
// returns them as JSON. It writes nothing anywhere: no database, no storage, no n8n.
//
// Switched off until the owner sets DECK_TAILOR_API_KEY in Vercel (Project > Settings > Environment Variables).
// Until then it answers 503 { error: "not_configured" } and the page shows "Try again".
//   DECK_TAILOR_API_KEY   required. Key for the model endpoint below.
//   DECK_TAILOR_BASE_URL  optional. OpenAI-compatible base URL. Default: the course endpoint the n8n workflows use.
//   DECK_TAILOR_MODEL     optional. If not set, the first chat model listed at ${BASE_URL}/models is used
//                         (models whose name says "embed" are skipped; the choice is cached per warm instance).
// Only signed-in Sponsorship Desk users can call it: the Supabase access token is checked first.
//
// What the model is told: it has no live web access, so everything it says about the company is general
// knowledge and is labelled "AI-suggested" on the page. It must not invent facts or numbers about the society.

const SUPABASE_URL = process.env.SUPABASE_URL || "https://dnaxphjuutotlwihtvhc.supabase.co";
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRuYXhwaGp1dXRvdGx3aWh0dmhjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3NDUzOTcsImV4cCI6MjExMjMyMTM5N30.r5mi7AxYYy2xnl7cSYBi6oMHiNURIzHXoJmqX84uOHc";
const DEFAULT_BASE_URL = "https://ai-120oss.devplusops.com/v1";
const baseUrl = env => String(env.DECK_TAILOR_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");

// The model to use: DECK_TAILOR_MODEL, or the first chat model the endpoint lists. Cached per base URL.
const modelCache = new Map();
async function pickModel(env, base, key, fetchImpl, signal) {
  const set = String(env.DECK_TAILOR_MODEL || "").trim();
  if (set) return set;
  if (modelCache.has(base)) return modelCache.get(base);
  const r = await fetchImpl(`${base}/models`, { signal, headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) throw Object.assign(new Error("models"), { code: r.status === 401 || r.status === 403 ? "model_auth" : "models_error", status: r.status });
  let j = null; try { j = await r.json(); } catch (e) { throw Object.assign(new Error("models"), { code: "models_error" }); }
  const ids = (j && Array.isArray(j.data) ? j.data : []).map(m => m && m.id).filter(id => typeof id === "string" && id);
  const id = ids.find(x => !/embed/i.test(x)) || null;
  if (!id) throw Object.assign(new Error("models"), { code: "no_model" });
  modelCache.set(base, id);
  return id;
}
const TIMEOUT_MS = 25000;

const str = (v, n) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim().slice(0, n));

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body); } catch (e) { return null; } }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 20000) return null; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch (e) { return null; }
}

async function signedIn(token, fetchImpl) {
  if (!token) return false;
  try {
    const r = await fetchImpl(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
    if (!r.ok) return false;
    const u = await r.json();
    return !!(u && u.id);
  } catch (e) { return false; }
}

function prompt(input) {
  const s = input.society || {}, ev = input.event || {};
  const facts = [
    `Society name: ${str(s.name, 120) || "(not given)"}`,
    s.type ? `Society type (saved by the society): ${str(s.type, 80)}` : "Society type: NOT SAVED. Do not guess it.",
    s.about ? `About the society (saved by the society): ${str(s.about, 400)}` : "About the society: NOT SAVED. Do not describe what the society does.",
    `Event: ${str(ev.name, 120) || "(not given)"}`,
    ev.audience ? `Expected attendance (society's own estimate): ${str(ev.audience, 20)}` : "",
    Array.isArray(input.packages) && input.packages.length ? `Sponsorship tiers on offer: ${input.packages.map(p => str(p, 60)).slice(0, 6).join(", ")}` : "",
  ].filter(Boolean).join("\n");
  return [
    { role: "system", content:
      "You help Pakistani university societies pitch sponsors. You have NO live web access: base company notes on " +
      "general knowledge only, keep them broad, and say so in 'caveat'. If you do not know the company, say that, set " +
      "confidence to 'low' and keep ideas generic. Never invent facts, numbers, past partnerships or audience figures " +
      "about the society: use only the society facts given. Do not quote statistics. Write in plain British English. " +
      "Return ONLY a JSON object with these keys: brand_focus (string, 1-2 sentences), recent_campaigns (array of up to 3 " +
      "short strings describing the kind of campaigns or themes the brand is known for, not exact dates), audience_overlap " +
      "(string), cobrand_subtitle (string under 12 words for the deck cover), why_points (array of 3 strings, each one " +
      "sentence on why this company and this society fit), activation_ideas (array of 3 objects {title, detail}, detail " +
      "under 30 words), confidence ('low'|'medium'|'high'), caveat (string)." },
    { role: "user", content: `Company: ${str(input.company, 80)}\nIndustry: ${str(input.industry, 60) || "(not given)"}\n\n${facts}` },
  ];
}

// The model's reply as an object, or null. Handles: plain JSON; ```json ... ``` fences (with or without the
// language tag, anywhere in the text); <think>...</think> reasoning before the answer (also when the closing tag
// is missing); prose with stray braces around the JSON; a BOM; and a JSON string that itself holds the JSON.
// Arrays, numbers and other non-objects are rejected.
function parseJson(text) {
  if (text == null) return null;
  if (typeof text === "object") return Array.isArray(text) ? null : text;
  let t = String(text).replace(/^\uFEFF/, "");
  if (/<\/think>/i.test(t)) t = t.slice(t.search(/<\/think>(?![\s\S]*<\/think>)/i) + 8);
  else t = t.replace(/<think>[\s\S]*$/i, m => (m.includes("{") && !/```/.test(m) ? m.replace(/^<think>/i, "") : ""));
  const asObject = s => {
    try {
      let v = JSON.parse(s);
      if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { return null; } }
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch (e) { return null; }
  };
  const candidates = [];
  const fences = [...t.matchAll(/```[ \t]*(?:json|JSON|javascript|js)?[ \t]*\r?\n?([\s\S]*?)```/g)].map(m => m[1].trim());
  candidates.push(...fences, t.trim());
  // Every balanced {...} block, outermost first, so "Here is {the} result: {...}" still finds the answer.
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== "{") continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { candidates.push(t.slice(i, j + 1)); i = j; break; }
    }
  }
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) candidates.push(t.slice(a, b + 1));
  for (const c of candidates) { const v = c && asObject(c); if (v && Object.keys(v).length) return v; }
  return null;
}

// Short, human sentences for every error code (the page shows them; no stack traces or raw bodies ever leave here).
const MESSAGES = {
  method_not_allowed: "Use POST for company research.",
  sign_in_required: "Your sign-in has expired. Sign in again, then try again.",
  not_configured: "Company research is not switched on yet.",
  company_required: "Type a company name first.",
  bad_request: "The request couldn't be read. Reload the page and try again.",
  timeout: "The research took too long. Try again in a minute.",
  network_error: "We couldn't reach the AI service just now. Try again in a minute.",
  models_error: "We couldn't get the list of AI models. Try again in a minute.",
  model_auth: "The AI service turned down the site's key. The site owner needs to check DECK_TAILOR_API_KEY.",
  no_model: "The AI service has no chat model available. The site owner can set DECK_TAILOR_MODEL.",
  model_not_found: "The AI model set for this site wasn't found. The site owner needs to check DECK_TAILOR_MODEL.",
  rate_limited: "The AI service is busy. Wait a minute and try again.",
  model_error: "We couldn't research that company just now. Try again in a minute.",
  bad_model_output: "The AI's answer came back in a form we couldn't read. Try again.",
  empty_model_output: "The AI sent back an empty answer. Try again.",
};
const fail = (res, status, code, extra) => send(res, status, Object.assign({ error: code, message: MESSAGES[code] || MESSAGES.model_error }, extra || {}));
// Upstream HTTP status -> our error code.
const upstreamCode = st => st === 401 || st === 403 ? "model_auth" : st === 404 ? "model_not_found" : st === 429 ? "rate_limited" : "model_error";

async function handler(req, res, deps) {
  const fetchImpl = (deps && deps.fetch) || fetch;
  const env = (deps && deps.env) || process.env;
  const key = String(((deps && "key" in deps) ? deps.key : env.DECK_TAILOR_API_KEY) || "").trim();
  const BASE_URL = baseUrl(env);
  if (req.method !== "POST") { res.setHeader && res.setHeader("Allow", "POST"); return fail(res, 405, "method_not_allowed"); }
  const token = str((req.headers && (req.headers.authorization || req.headers.Authorization)) || "", 4000).replace(/^Bearer\s+/i, "");
  if (!(await signedIn(token, fetchImpl))) return fail(res, 401, "sign_in_required");
  if (!key) return fail(res, 503, "not_configured");
  const input = await readBody(req);
  if (!input || typeof input !== "object") return fail(res, 400, "bad_request");
  if (!str(input.company, 80)) return fail(res, 400, "company_required");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let MODEL;
  try {
    MODEL = await pickModel(env, BASE_URL, key, fetchImpl, ctrl.signal);
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === "AbortError") return fail(res, 504, "timeout");
    return fail(res, 502, (e && e.code) || "network_error", e && e.status ? { status: e.status } : undefined);
  }
  try {
    const call = jsonMode => fetchImpl(`${BASE_URL}/chat/completions`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(Object.assign({ model: MODEL, temperature: 0.4, messages: prompt(input) }, jsonMode ? { response_format: { type: "json_object" } } : {})),
    });
    let r = await call(true);
    // Some OpenAI-compatible servers reject response_format with 400/422: ask once more without it.
    if (r.status === 400 || r.status === 422) r = await call(false);
    if (!r.ok) {
      // A cached auto-picked model that has gone away is forgotten, so the next call picks again.
      if (r.status === 404 && !String(env.DECK_TAILOR_MODEL || "").trim()) modelCache.delete(BASE_URL);
      return fail(res, 502, upstreamCode(r.status), { status: r.status });
    }
    let j = null; try { j = await r.json(); } catch (e) { return fail(res, 502, "bad_model_output"); }
    const msg = j && Array.isArray(j.choices) && j.choices[0] && j.choices[0].message;
    const content = msg && (typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map(p => (p && p.text) || "").join("") : "");
    // Reasoning models sometimes leave content empty and put the answer in reasoning_content.
    const text = content && content.trim() ? content : (msg && typeof msg.reasoning_content === "string" ? msg.reasoning_content : "");
    if (!text || !text.trim()) return fail(res, 502, "empty_model_output");
    const out = parseJson(text);
    if (!out) return fail(res, 502, "bad_model_output");
    return send(res, 200, { ok: true, source: "ai_general_knowledge", model: MODEL, company: str(input.company, 80), industry: str(input.industry, 60), result: out });
  } catch (e) {
    return fail(res, e && e.name === "AbortError" ? 504 : 502, e && e.name === "AbortError" ? "timeout" : "network_error");
  } finally { clearTimeout(timer); }
}

module.exports = (req, res) => handler(req, res);
module.exports.handler = handler;
module.exports.parseJson = parseJson;
module.exports.MESSAGES = MESSAGES;
module.exports.prompt = prompt;
module.exports.pickModel = pickModel;
module.exports.baseUrl = baseUrl;
module.exports._modelCache = modelCache;
