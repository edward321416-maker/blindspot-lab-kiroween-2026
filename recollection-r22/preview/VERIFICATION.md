# Re:Collection English local review preview: verification

**Verdict: ENGLISH_CONTENT_VISIBLE_PASS** · content status remains `LOCAL_REVIEW_ONLY`, `publishable:false`, `USER_R22_CONTENT_REVIEW_PENDING`.

## Why the previous preview showed no content

Observed in a headful Edge window (`diagnosis/old_preview_diagnosis.json`, `diagnosis/old_caseA_first_screen_headful.png`):

- It was not a JavaScript failure, missing data, a review-state gate or a file:// block. There were 0 console errors, the state was CURRENT, 2 visitor questions were rendered, and no Edge policy or profile setting blocks JavaScript.
- It was the wrong artifact: the R2.2 authoring tool, not a visitor experience. The first screen was a Korean header and the start of a record-input form. In a 1280×800 window (674 px viewport), the first question started at y ≈ 2,278 px and the visitor questions at y ≈ 3,765 px, 3–5 screens down.
- `START_PREVIEW.cmd` opened `index.html`, which held only two links.
- The earlier check counted elements in the DOM, not what a person sees.

## What this preview is

- Built by `tools/build.mjs` from the saved R2.2 server views `R22_RIGHTS_FIX_REVIEW_20261123T081332Z/evidence/live_case{A,B}_log.json` (`views.afterReview`). No model was called.
- The questions, options, quotations, offsets, records, review status and receipts are the saved values. The build refuses to run if:
  - a quotation does not equal its record slice,
  - a record is not `DEMO_OWNED`,
  - the reviewed wording differs from the generated wording,
  - any Korean string lacks a translation.
- Reuses the R2.2 stylesheet `app.css` byte for byte; `preview.css` adds layout only.
- Written for this preview and labelled as such:
  - the English translations,
  - the two story introductions, which add no facts,
  - the reviewer notes, which are condensed from the independent review and are not an answer key.
- R2.2 has no answer key, so none was added.

## Checked in headful Edge 158 (fresh profile), entering from index.html by click

`node tools/verify.mjs`, exit 0, result in `screenshots/VERIFY_RESULT.json`:

| Check | Case A 1440 | Case B 1440 | Case A 390 | Case B 390 |
|---|---|---|---|---|
| Page not empty; trust panel and story in the first screen | ✓ | ✓ | ✓ | ✓ |
| 3 story paragraphs visible | ✓ | ✓ | ✓ | ✓ |
| Both documents: exact original text and title on screen, translation visible, rights DEMO_OWNED | ✓ | ✓ | ✓ | ✓ |
| Saved questions, all 3 options each, and quotations present exactly (compared with the original log) | ✓ | ✓ | ✓ | ✓ |
| Highlights equal the quotations | ✓ | ✓ | ✓ | ✓ |
| 11/11 question elements visible, not covered (element-from-point check) | ✓ | ✓ | ✓ | ✓ |
| "Show in the document" scrolls to and flashes the passage | ✓ | ✓ | ✓ | ✓ |
| Recording without a choice gives a prompt; recording both judgements shows the result and reviewer note | ✓ | ✓ | ✓ | ✓ |
| No Korean outside elements labelled `lang="ko"` | ✓ | ✓ | ✓ | ✓ |
| No horizontal overflow or clipped controls | ✓ | ✓ | ✓ | ✓ |

The start page links work and it is English-only at both widths. Console errors or warnings: 0. Non-file network requests: 0. `START_PREVIEW.cmd` exited 0 and opened `index.html` in Edge.

The checker initially failed one item because `innerText` returns the CSS-uppercased "REVIEWER NOTE". The match was made case-insensitive; no other assertion was changed.
