// Fill these in from Supabase: Project Settings > API.
// The anon key is safe to publish: row-level security decides what it can read.
window.APP_CONFIG = {
  SUPABASE_URL: "https://dnaxphjuutotlwihtvhc.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRuYXhwaGp1dXRvdGx3aWh0dmhjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY3NDUzOTcsImV4cCI6MjExMjMyMTM5N30.r5mi7AxYYy2xnl7cSYBi6oMHiNURIzHXoJmqX84uOHc",

  // Shown on the landing page and the Plan page. Pilot price from the P0-5 cost model (approved
  // model, price provisional): not yet validated with societies. Change it here only.
  PRO_PRICE_LABEL: "Rs 2,500/month",
  PRO_PRICE_NOTE: "Pilot Price",

  // Largest file the site will upload (MB). OI-1/OI-2: raise to 25 only after the owner has run the
  // read-only query R1 (storage bucket file_size_limit) and set the bucket limit to match.
  UPLOAD_MAX_MB: 10,

  // n8n webhook addresses (course n8n). These only answer once the workflow is
  // published in n8n; until then the site shows a friendly "try again" message
  // and logs the failure (A9). Empty a line to switch that feature off.
  // What each webhook receives and must return: README.md, "Webhook contract".
  N8N: {
    draft_outreach: "https://n8n.devplusops.com/webhook/sponsorship-desk/draft-outreach",   // workflow 1: write a draft for one lead
    index_deck:     "https://n8n.devplusops.com/webhook/sponsorship-desk/index-deck",   // workflow 2: index an uploaded file
    classify_reply: "https://n8n.devplusops.com/webhook/sponsorship-desk/classify-reply",   // workflow 3: label a pasted sponsor reply
    setup_society:  "https://n8n.devplusops.com/webhook/sponsorship-desk/setup-society",   // workflow 5: profile + style note from set-up answers
    ask_deck:       "https://n8n.devplusops.com/webhook/sponsorship-desk/ask-deck",   // answer a question from the society's documents
    send_email:     "https://n8n.devplusops.com/webhook/sponsorship-desk/send-email",   // workflow 7: send one approved email from the shared desk Gmail
  },
};
