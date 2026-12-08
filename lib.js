// Shared helpers for every page.
const cfg = window.APP_CONFIG || {};
const configMissing =
  !cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes("YOUR-PROJECT-REF") ||
  !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_ANON_KEY.includes("YOUR-ANON");

const sb = configMissing ? null : supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

// Turn technical errors into messages a customer can act on (A9).
function friendlyError(err) {
  const msg = (err && (err.message || err.error_description || String(err))) || "";
  if (msg.startsWith("PLAN_LIMIT: ")) return msg.replace("PLAN_LIMIT: ", "");
  if (/Invalid login credentials/i.test(msg)) return "That email and password don't match. Check them and try again.";
  if (/already registered|already been registered/i.test(msg)) return "An account with this email already exists. Sign in instead.";
  if (/Email not confirmed/i.test(msg)) return "Please confirm your email first: open the link we sent you, then sign in.";
  if (/invalid.*email|email.*invalid|validate email/i.test(msg)) return "That email address doesn't look right. Check for typos, like a full stop at the end.";
  if (/Password should be at least/i.test(msg)) return "Use a password of at least 8 characters.";
  if (/rate limit|too many/i.test(msg)) return "Too many attempts in a short time. Wait a minute and try again.";
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return "We couldn't reach the server. Check your connection and try again.";
  if (/row-level security/i.test(msg)) return "You don't have permission to do that for this society.";
  return "Something went wrong on our side. Please try again. If it keeps happening, tell us what you were doing.";
}

function show(el, text, kind = "error") {
  el.textContent = text;
  el.className = "notice " + kind;
  el.hidden = !text;
}

function guardConfig(el) {
  if (configMissing) {
    show(el, "The site isn't connected to its database yet. (Owner: fill in config.js.)");
    return false;
  }
  return true;
}

async function currentSession() {
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session;
}

async function requireSession() {
  const session = await currentSession();
  if (!session) { location.href = "signin.html"; return null; }
  return session;
}

// Returns the signed-in user's society. On first sign-in, creates it from the
// society name given at sign-up; the database makes the creator its president.
async function getMySociety(user) {
  const { data, error } = await sb
    .from("members")
    .select("role, societies(id, name, plan, university)")
    .eq("user_id", user.id)
    .limit(1);
  if (error) throw error;
  if (data.length && data[0].societies) return { ...data[0].societies, role: data[0].role };

  const name = (user.user_metadata && user.user_metadata.society_name) || "";
  if (!name.trim()) return null;
  const { data: created, error: e2 } = await sb
    .from("societies").insert({ name: name.trim() }).select().single();
  if (e2) throw e2;
  return { ...created, role: "president" };
}

async function signOut() {
  if (sb) await sb.auth.signOut();
  location.href = "index.html";
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (busy) { button.dataset.label = button.textContent; button.textContent = label || "Please wait…"; }
  else if (button.dataset.label) button.textContent = button.dataset.label;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
