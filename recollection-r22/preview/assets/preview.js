// Re:Collection R2.2 English local review preview. Renders window.RC_CASE (saved R2.2 content) with textContent only.
// Classic script (works from file://). Nothing is stored or sent anywhere; choices live only in this page.
(function () {
  "use strict";
  var C = window.RC_CASE;
  var app = document.getElementById("app");
  function el(tag, cls, text, attrs) {
    var x = document.createElement(tag);
    if (cls) x.className = cls;
    if (text !== undefined && text !== null) x.textContent = text;
    if (attrs) Object.keys(attrs).forEach(function (k) { x.setAttribute(k, attrs[k]); });
    return x;
  }
  function ko(tag, cls, text) { return el(tag, cls, text, { lang: "ko" }); }
  function short(h) { return h ? h.slice(0, 12) + "…" : "none"; }
  function kv(rows) {
    var dl = el("dl", "kv");
    rows.forEach(function (r) { dl.appendChild(el("dt", "", r[0])); dl.appendChild(el("dd", "", r[1])); });
    return dl;
  }
  if (!C || !app) return;
  app.textContent = "";

  // Rights gate (defence in depth; the build also refuses withdrawn records).
  var withdrawn = C.documents.filter(function (d) { return d.rights !== "DEMO_OWNED"; });
  if (withdrawn.length > 0) {
    var m = el("main", "", null, { id: "main" });
    var s = el("section"); s.appendChild(el("h1", "", C.title));
    s.appendChild(el("p", "held", "Rights to one or more records have been withdrawn. Their content, the AI questions and the visitor experience are not shown."));
    m.appendChild(s); app.appendChild(m); return;
  }

  var docName = {};
  C.documents.forEach(function (d) { docName[d.docId] = d.labelEn; });

  // Header
  var header = el("header");
  var h = el("p", "small"); var home = el("a", "", "← All cases", { href: "index.html" }); h.appendChild(home);
  header.appendChild(h);
  var h1 = el("h1", "", C.title + " "); h1.appendChild(el("span", "tag", "Local review preview")); header.appendChild(h1);
  app.appendChild(header);

  var main = el("main", "", null, { id: "main" });
  app.appendChild(main);

  // Trust and status panel
  var st = C.status, pv = C.provider;
  var trust = el("section", "trust", null, { "aria-label": "Status of this content" });
  trust.appendChild(el("p", "trust-head", "LOCAL_REVIEW_ONLY · not a published exhibition · publishable: false"));
  var ul = el("ul", "trust-list");
  [
    "The questions and answer options were written by an AI model (local " + pv.model + ", digest " + short(pv.modelDigest) + ") and are shown exactly as saved. Status when generated: " + st.generationStatus + ".",
    "Review status: DEMO review (" + st.reviewId + ") made by an automated test step on 23 November 2026. This is not curator or human approval. User content review: " + st.userContentReview + ".",
    "Both records are fictional. historicalTruthVerified: " + st.historicalTruthVerified + ". A quotation shows what a record says, not that it is true.",
    "The original records are in Korean. English translations were written for this preview by the review assistant and are labelled; the exact Korean text and quotations are shown alongside.",
  ].forEach(function (t) { ul.appendChild(el("li", "", t)); });
  trust.appendChild(ul);
  main.appendChild(trust);

  // Story
  var story = el("section", "", null, { id: "story" });
  story.appendChild(el("h2", "", "The story"));
  C.intro.forEach(function (p, i) { story.appendChild(el("p", i === 0 ? "lead" : "", p)); });
  story.appendChild(el("p", "small", "Introduction written for this preview from the two records. It adds no facts beyond what they say."));
  main.appendChild(story);

  // Documents
  var docs = el("section", "", null, { id: "documents" });
  docs.appendChild(el("h2", "", "The documents"));
  docs.appendChild(el("p", "small", "Yellow highlights are the exact passages the AI cited as evidence. Use “Show in the document” beside each quotation below to jump to it."));
  var grid = el("div", "grid2");
  C.documents.forEach(function (d) {
    var card = el("article", "card doc", null, { id: "doc-" + d.docId });
    card.appendChild(el("h3", "", d.labelEn));
    card.appendChild(el("p", "doc-title", d.titleEn));
    card.appendChild(el("p", "label-line", "English translation (written for this preview):"));
    card.appendChild(el("p", "translation", d.textEn));
    if (d.note) card.appendChild(el("p", "small", "Note: " + d.note));
    card.appendChild(el("p", "label-line", "Original record (Korean), exact text:"));
    card.appendChild(ko("p", "orig-title", d.title));
    var body = ko("div", "src-text");
    var cuts = [];
    d.spans.filter(function (s) { return s.field === "text"; }).forEach(function (s) { cuts.push({ start: s.start, end: s.end, kind: "mark", ids: s.evidenceIds }); });
    d.warnings.forEach(function (w) { cuts.push({ start: w.start, end: w.end, kind: "flag", code: w.code }); });
    cuts.sort(function (a, b) { return a.start - b.start; });
    var at = 0;
    cuts.forEach(function (c) {
      if (c.start < at) return;
      body.appendChild(document.createTextNode(d.text.slice(at, c.start)));
      var seg;
      if (c.kind === "mark") {
        seg = el("mark", "", d.text.slice(c.start, c.end), { "data-ev": c.ids.join(" "), tabindex: "-1", title: "Cited as " + c.ids.join(", ") });
      } else {
        seg = el("span", "flagged", d.text.slice(c.start, c.end), { title: "Instruction-like text: treated as data, cannot be quoted" });
      }
      body.appendChild(seg);
      at = c.end;
    });
    body.appendChild(document.createTextNode(d.text.slice(at)));
    card.appendChild(body);
    d.warnings.forEach(function (w) {
      card.appendChild(el("p", "warn", "Flagged: characters " + w.start + "–" + w.end + " look like an instruction to the AI. Re:Collection treats them as data only and does not allow them to be quoted (" + w.code + ")."));
    });
    card.appendChild(kv([["Record ID", d.docId], ["Rights", d.rights], ["Text SHA-256", short(d.textSha256)]]));
    grid.appendChild(card);
  });
  docs.appendChild(grid);
  main.appendChild(docs);

  // Questions
  var EXPLAIN = {
    RECORDED_VALUE: function (o) { return "A “recorded value” option is meant to state only what its linked quotation (" + o.evidenceId + ") says. Re:Collection checks the quotation against the record character by character; it does not check the option's wording automatically."; },
    INFERENCE: function () { return "An inference goes beyond what the quotations say. Re:Collection marks it as needing human review."; },
    WITHHOLD_JUDGEMENT: function () { return "This option withholds judgement: it says the records do not settle the question."; },
  };
  C.questions.forEach(function (q, qi) {
    var sec = el("section", "", null, { id: "question-" + q.questionId });
    sec.appendChild(el("h2", "", "Question " + (qi + 1) + " of " + C.questions.length));
    var card = el("div", "q", null, { "data-question": q.questionId });
    card.appendChild(el("span", "badge", "AI-generated draft · DEMO-reviewed, not approved"));
    card.appendChild(el("h3", "question-en", q.textEn));
    var origQ = el("p", "orig-line"); origQ.appendChild(el("span", "label-inline", "Original AI wording (Korean): ")); origQ.appendChild(ko("span", "", q.text));
    card.appendChild(origQ);

    card.appendChild(el("h4", "", "Evidence the AI cited"));
    q.evidence.forEach(function (e) {
      var box = el("div", "quote", null, { "data-evidence": e.evidenceId });
      box.appendChild(el("strong", "", e.evidenceId + " · " + e.sourceLabelEn + " · " + e.field + ", characters " + e.start + "–" + e.end));
      var oq = el("p", "orig-line"); oq.appendChild(el("span", "label-inline", "Exact quotation (Korean original): ")); oq.appendChild(ko("span", "", "“" + e.quote + "”"));
      box.appendChild(oq);
      var tq = el("p", ""); tq.appendChild(el("span", "label-inline", "English translation: ")); tq.appendChild(el("span", "", e.quoteEn));
      box.appendChild(tq);
      box.appendChild(el("p", "small", e.b5EvidenceLabel + " Matches the record exactly (quotation SHA-256 " + short(e.quoteSha256) + ")."));
      var b = el("button", "", "Show in the document", { type: "button", "data-show": e.evidenceId });
      b.addEventListener("click", function () { show(e.evidenceId); });
      box.appendChild(b);
      card.appendChild(box);
    });

    var form = el("div", "judge");
    var fs1 = el("fieldset"); fs1.appendChild(el("legend", "", "1. Which quotation do you rely on?"));
    q.evidence.forEach(function (e) {
      var row = el("div", "radio-row"); var id = "ev-" + e.evidenceId;
      var i = el("input", "", null, { type: "radio", name: q.questionId + "-ev", id: id, value: e.evidenceId });
      var l = el("label", "", null, { for: id }); l.appendChild(el("span", "", e.evidenceId + " (" + e.sourceLabelEn + "): " + e.quoteEn));
      row.appendChild(i); row.appendChild(l); fs1.appendChild(row);
    });
    var fs2 = el("fieldset"); fs2.appendChild(el("legend", "", "2. Which statement is closest to your judgement?"));
    q.options.forEach(function (o) {
      var row = el("div", "radio-row"); var id = "op-" + o.choiceId;
      var i = el("input", "", null, { type: "radio", name: q.questionId + "-op", id: id, value: o.choiceId });
      var l = el("label", "", null, { for: id });
      l.appendChild(el("strong", "", o.choiceId.slice(-1) + ". " + o.stanceEn + " — "));
      l.appendChild(el("span", "", o.textEn));
      var orig = el("span", "orig-line block"); orig.appendChild(el("span", "label-inline", "Original AI wording (Korean): ")); orig.appendChild(ko("span", "", o.text));
      l.appendChild(orig);
      row.appendChild(i); row.appendChild(l); fs2.appendChild(row);
    });
    var btn = el("button", "primary", "Record my judgement", { type: "button", "data-record": q.questionId });
    var out = el("div", "result", null, { "aria-live": "polite", "data-result": q.questionId });
    btn.addEventListener("click", function () {
      var ev = fs1.querySelector("input:checked"), op = fs2.querySelector("input:checked");
      out.textContent = "";
      if (!ev || !op) { out.appendChild(el("p", "warn", "Choose one quotation and one statement first.")); return; }
      var o = q.options.filter(function (x) { return x.choiceId === op.value; })[0];
      out.appendChild(el("p", "ack", "Judgement recorded in this page only: statement " + o.choiceId.slice(-1) + " (" + o.stanceEn + "), relying on " + ev.value + "."));
      out.appendChild(el("p", "", "Re:Collection R2.2 does not mark answers right or wrong, and this content has no answer key. This is a review interaction."));
      var w = el("div", "explain");
      w.appendChild(el("h4", "", "What the evidence supports"));
      w.appendChild(el("p", "", EXPLAIN[o.stance](o)));
      if (o.evidenceId && o.evidenceId !== ev.value) w.appendChild(el("p", "small", "The statement you chose is linked by the AI to " + o.evidenceId + "; you relied on " + ev.value + "."));
      w.appendChild(el("p", "label-line", "Reviewer note (independent review, 23 November 2026; not an answer key):"));
      w.appendChild(el("p", "", q.reviewerNote));
      out.appendChild(w);
    });
    form.appendChild(fs1); form.appendChild(fs2); form.appendChild(btn); form.appendChild(out);
    card.appendChild(form);
    sec.appendChild(card);
    main.appendChild(sec);
  });

  // About
  var about = el("section", "", null, { id: "about" });
  about.appendChild(el("h2", "", "About this content"));
  about.appendChild(kv([
    ["Generator", pv.kind + " · " + pv.name + " · " + pv.model],
    ["Model digest", pv.modelDigest],
    ["Prompt", pv.promptVersion + " · SHA-256 " + short(pv.promptSha256)],
    ["Source set SHA-256", pv.sourceSetSha256],
    ["Model response SHA-256", pv.rawResponseSha256],
    ["Usage", pv.usage.promptTokens + " input tokens · " + pv.usage.outputTokens + " output tokens · " + pv.usage.ms + " ms"],
    ["Rejected by grounding", String(pv.rejected)],
    ["Generation status", st.generationStatus],
    ["Review", st.reviewStatus + " (DEMO only; authenticated reviewer: " + st.authenticatedReviewer + ")"],
    ["Receipts", st.receipts.map(function (r) { return r.questionId + " " + short(r.receiptDigest) + " " + r.generator + (r.valid ? " valid" : " invalid"); }).join(" · ")],
    ["Saved data", C.source.log + " (" + C.source.view + ", SHA-256 " + short(C.source.logSha256) + ")"],
  ]));
  main.appendChild(about);
  app.appendChild(el("footer", "small", "Re:Collection R2.2 · local review preview · nothing on this page is saved or sent anywhere."));

  function show(id) {
    var marks = document.querySelectorAll("mark[data-ev]");
    for (var i = 0; i < marks.length; i++) {
      if ((" " + marks[i].getAttribute("data-ev") + " ").indexOf(" " + id + " ") >= 0) {
        var mk = marks[i];
        mk.scrollIntoView({ block: "center" });
        mk.classList.add("flash");
        mk.focus({ preventScroll: true });
        setTimeout(function () { mk.classList.remove("flash"); }, 2500);
        return;
      }
    }
  }
})();
