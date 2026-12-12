// Sponsorship deck builder (feat/sponsorship-deck).
// Turns data the society has already saved into a 6-slide deck. No AI, no n8n call, no database writes:
// every line comes from a saved field, or is a fixed sentence, or is a clearly marked gap to fill in.
//
// OI-1 guardrail: when society_type or about is empty, the deck shows a gap. It never guesses what the
// society is or does. Every number on the reach slide is marked as an estimate.
(function (root) {
  "use strict";

  const SOCIETY_TYPE_LABEL = {
    arts_culture: "Arts and culture", business_finance: "Business and finance", community_service: "Community service and welfare",
    debating_literary: "Debating and literary", film_media: "Film and media", music_performing: "Music, dance and drama",
    religious: "Religious", science_tech: "Science and technology", sports: "Sports", other: "Other",
  };
  const FUNDING_LABEL = { cash: "Cash", in_kind: "In-kind (products, food)", media_barter: "Media or barter", title: "Title sponsorship", category: "Category sponsorship" };
  const CATEGORY_LABEL = { telecom: "Telecom", banking: "Banking and fintech", fmcg: "Food, drinks, FMCG", tech: "Tech", retail: "Retail and sportswear", education: "Education", media: "Media", other: "Other" };

  const clean = v => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
  const num = v => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
  const money = n => "Rs " + Number(n).toLocaleString("en-PK");
  const count = n => Number(n).toLocaleString("en-PK");
  function day(d) {
    if (!d) return "";
    const x = new Date(String(d).length === 10 ? d + "T00:00:00" : d);
    return isNaN(x) ? "" : x.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  }
  function dateRange(a, b) {
    const s = day(a), e = day(b);
    if (s && e && s !== e) return `${s} to ${e}`;
    return s || e;
  }

  // Packages that cover this event: an empty event_ids list means "every event". Largest amount first.
  function packagesForEvent(packages, eventId) {
    return (packages || [])
      .filter(p => !p.event_ids || !p.event_ids.length || !eventId || p.event_ids.includes(eventId))
      .slice()
      .sort((a, b) => (num(b.amount) ?? -1) - (num(a.amount) ?? -1));
  }

  // An item is one editable line on a slide. gap: nothing saved, shown highlighted. est: an estimate.
  const T = (key, role, text, extra) => Object.assign({ key, role, text: clean(text) }, extra || {});
  const G = (key, role, hint, extra) => Object.assign({ key, role, text: hint, gap: true }, extra || {});

  // data: { society, profile, about, event, lead, packages }
  //   society  { name, university, contact_email }
  //   profile  society_profile row or null
  //   about    { society_type, about } kept in this browser before migration 20261216 (Set-up fallback), or null
  //   event    events row (required)
  //   lead     leads row or null for a general deck
  //   packages packages rows (all of them; filtered here)
  function buildDeck(data) {
    const soc = data.society || {};
    const p = data.profile || {};
    const local = data.about || {};
    const ev = data.event || {};
    const lead = data.lead || null;
    const company = lead ? clean(lead.company) : "";
    const socName = clean(soc.name) || "Our society";
    const societyType = clean(p.society_type) || clean(local.society_type);
    const aboutText = clean(p.about) || clean(local.about);
    const when = dateRange(ev.start_date, ev.end_date);
    const venue = clean(ev.venue);
    const audience = num(ev.audience_size);
    const pkgs = packagesForEvent(data.packages, ev.id);
    const funding = (p.funding_types || []).map(f => FUNDING_LABEL[f]).filter(Boolean);
    const cats = (p.sponsor_categories || []).map(c => CATEGORY_LABEL[c]).filter(Boolean);

    // Layout: items with col "left" / "right" go in two panels; the panel headings (labels) are fixed text.
    const L = it => Object.assign(it, { col: "left" }), R = it => Object.assign(it, { col: "right" });

    // 1. Cover
    const cover = [
      T("kicker", "kicker", "Sponsorship proposal"),
      T("title", "title", clean(ev.name) || "Our event"),
      T("by", "sub", [socName, clean(soc.university)].filter(Boolean).join(" · ")),
      when || venue ? T("when", "chip", [when, venue].filter(Boolean).join(" · ")) : G("when", "chip", "[Add the event date and venue on the Desk page]"),
      T("for", "chip", company ? `Prepared for ${company}` : "Prepared for our sponsors"),
    ];
    if (lead && clean(lead.contact_name)) cover.push(T("attn", "meta", `Attention: ${clean(lead.contact_name)}${clean(lead.contact_designation) ? ", " + clean(lead.contact_designation) : ""}`));

    // 2. About the society & event (OI-1: gaps, never guesses)
    const about = [
      T("kicker", "kicker", "About us"),
      T("title", "title", `About ${socName}`),
      L(societyType ? T("type", "label", SOCIETY_TYPE_LABEL[societyType] ? `${SOCIETY_TYPE_LABEL[societyType]} society` : societyType)
                    : G("type", "label", "[Society type not set. Add it on the Set-up page]")),
      L(aboutText ? T("about", "para", aboutText)
                  : G("about", "para", "[Add one or two sentences on what your society does, on the Set-up page. We don't write this for you.]")),
    ];
    if (clean(p.past_sponsors)) about.push(L(T("past", "meta", `Past sponsors: ${clean(p.past_sponsors)}`)));
    about.push(R(T("event-h", "h", clean(ev.name) || "Our event")));
    about.push(R(clean(ev.notes) ? T("event", "para", ev.notes) : G("event", "para", "[Add a line about the event: what happens and why people come]")));
    if (when || venue) about.push(R(T("event-when", "meta", [when, venue].filter(Boolean).join(" · "))));

    // 3. Audience & brand fit
    const fit = [
      T("kicker", "kicker", "Audience and brand fit"),
      T("title", "title", company ? `Why ${company} and ${socName}` : "Who you will reach"),
      L(audience != null ? T("aud", "stat", `${count(audience)} expected attendees`, { est: true, note: "Estimate entered for this event" })
                         : G("aud", "stat", "[Add expected attendance to this event]", { est: true })),
      L(G("who", "para", "[Describe who attends: students, alumni, families, professionals...]")),
      company ? R(G("why", "bullet", `[One line on why ${company} is a good fit for this audience]`)) : null,
      cats.length ? R(T("cats", "bullet", `Sponsor categories we partner with: ${cats.join(", ")}`)) : null,
      funding.length ? R(T("ways", "bullet", `Ways to partner: ${funding.join(", ")}`)) : null,
      !company && !cats.length && !funding.length ? R(G("why", "bullet", "[Add why this audience matters to a sponsor]")) : null,
    ].filter(Boolean);

    // 4. Tiers & deliverables, from saved packages only
    const tiers = [
      T("kicker", "kicker", "Sponsorship tiers"),
      T("title", "title", "Tiers and deliverables"),
    ];
    if (!pkgs.length) tiers.push(G("none", "para", "[No packages saved for this event yet. Add them on the Files & packages page (Deck tab).]"));
    pkgs.forEach((x, i) => {
      const amount = num(x.amount);
      tiers.push({
        key: `tier${i}`, role: "tier", pkgId: x.id,
        parts: [
          T(`tier${i}.name`, "tier-name", x.name),
          T(`tier${i}.price`, "tier-price", amount != null ? money(amount) + (x.in_kind ? " in kind" : "") : (x.in_kind ? "In kind" : "Amount to be agreed")),
          clean(x.includes) ? T(`tier${i}.includes`, "tier-includes", x.includes) : G(`tier${i}.includes`, "tier-includes", "[Add what this package includes]"),
        ],
      });
    });

    // 5. Expected reach & impact: every figure is an estimate, never a guarantee
    const reach = [
      T("kicker", "kicker", "Estimates and projections"),
      T("title", "title", "Expected reach and impact"),
      audience != null ? T("att", "stat", `${count(audience)} people`, { est: true, note: "Expected attendance at the event" })
                       : G("att", "stat", "[Add expected attendance]", { est: true, note: "Expected attendance at the event" }),
      num(p.events_planned) != null ? T("evs", "stat", `${count(p.events_planned)} events`, { est: true, note: "Events we plan to run this year" }) : null,
      G("social", "stat", "[Add your social following]", { est: true, note: "Online reach, e.g. Instagram followers" }),
      G("impr", "stat", "[Add expected impressions]", { est: true, note: "Posts, reels and screens where the sponsor appears" }),
      T("foot", "foot", `All figures are estimates based on numbers ${socName} entered. They are projections, not audited results or guarantees.`),
    ].filter(Boolean);

    // 6. Next steps & contact
    const deadline = day(p.deadline);
    const next = [
      T("kicker", "kicker", "Next steps"),
      T("title", "title", "Next steps and contact"),
      L(T("s1", "step", company ? `Pick the tier that suits ${company}` : "Pick the tier that suits your brand")),
      L(T("s2", "step", deadline ? `Confirm by ${deadline}` : "Reply to confirm your interest")),
      L(T("s3", "step", "Book a short call with us to agree the details")),
      R(clean(p.president_name) ? T("pres", "para", `${clean(p.president_name)}, President, ${socName}`) : G("pres", "para", "[Add your president's name on the Set-up page]")),
      R(clean(soc.contact_email) ? T("email", "para", clean(soc.contact_email)) : G("email", "para", "[Add your society's contact email]")),
      R(T("thanks", "sub", "Thank you")),
    ];

    return [
      { id: "cover", n: 1, name: "Cover", items: cover },
      { id: "about", n: 2, name: "About the Society & Event", items: about, labels: { left: "The society", right: "The event" } },
      { id: "fit", n: 3, name: "Audience & Brand Fit", items: fit, labels: { left: "Audience", right: "Brand fit" } },
      { id: "tiers", n: 4, name: "Sponsorship Tiers & Deliverables", items: tiers },
      { id: "reach", n: 5, name: "Expected Reach / Impact (estimates)", items: reach },
      { id: "next", n: 6, name: "Next Steps & Contact", items: next, labels: { left: "What happens next", right: "Contact" } },
    ];
  }

  // Every editable line of a slide, in order (tiers expand into their parts).
  function fieldsOf(slide) {
    return slide.items.flatMap(it => (it.parts ? it.parts : [it]));
  }

  // Applies the user's edits ({ "slideId:key": "text" }) and returns the text to show for one field.
  function fieldText(slide, f, edits) {
    const k = slide.id + ":" + f.key;
    return edits && Object.prototype.hasOwnProperty.call(edits, k) ? edits[k] : f.text;
  }
  // A gap stays a gap until the user types something other than the hint.
  function isGap(slide, f, edits) {
    if (!f.gap) return false;
    const t = clean(fieldText(slide, f, edits));
    return !t || t === clean(f.text) || /^\[.*\]$/.test(t);
  }
  function openGaps(slides, edits) {
    return slides.flatMap(s => fieldsOf(s).filter(f => isGap(s, f, edits)).map(f => ({ slide: s, field: f })));
  }

  // Plain text of the whole deck for "Copy Deck Text".
  function deckText(slides, edits) {
    return slides.map(s => {
      const lines = [`Slide ${s.n}: ${s.name}`];
      let col = null, step = 0;
      s.items.forEach(it => {
        if (it.col && it.col !== col && s.labels && s.labels[it.col]) lines.push("", s.labels[it.col] + ":");
        col = it.col || col;
        if (it.parts) {
          const [name, price, inc] = it.parts.map(f => clean(fieldText(s, f, edits)));
          lines.push(`- ${name} (${price}): ${inc}`);
          return;
        }
        const t = clean(fieldText(s, it, edits));
        if (!t || it.role === "kicker") return;
        if (it.role === "bullet") lines.push("- " + t);
        else if (it.role === "step") lines.push(`${++step}. ${t}`);
        else if (it.role === "stat") lines.push(`- ${t}${it.note ? " (" + it.note + ")" : ""}${it.est ? " [estimate]" : ""}`);
        else if (it.role === "h") it.col ? lines.push(t) : lines.push("", t);
        else lines.push(t);
      });
      return lines.join("\n");
    }).join("\n\n");
  }

  const api = { buildDeck, packagesForEvent, fieldsOf, fieldText, isGap, openGaps, deckText, SOCIETY_TYPE_LABEL };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DeckBuilder = api;
})(typeof window !== "undefined" ? window : this);
