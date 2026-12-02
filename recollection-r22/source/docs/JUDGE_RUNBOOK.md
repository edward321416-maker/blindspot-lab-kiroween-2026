# Re:Collection — judge runbook

About 3 minutes. Tested in Microsoft Edge 157 and 158 on Windows (headless and visual checks). Other browsers have not been tested yet.

All records are fictional. The questions are fixed editorial templates written during development: they are not AI-generated at runtime and not approved by a real curator. "Demo review" is a demo action only.

## Open the app

- **Hosted judge URL:** `<not yet decided — the candidate has not been published>`.
- **Locally:** install Node.js 24 or newer, then from the repository root run the two commands below and open the printed address.

```
npm run static:build -- --out dist
node tools/static-build/serve.ts dist
```

Everything runs in your browser tab. Your session is independent of every other judge. Nothing is stored, and reloading starts over. An English guide is on the page itself; the rest of the UI is in Korean.

## Walkthrough

1. **Screen 1 · 자료 확인 (Sources).** The ARC case is loaded first.
   - Press **"이 사례로 전환: EXH-11 …"** to switch to the museum case.
   - Each record card shows its type, status value, content hash, rights and rights history.
   - It also lists every field with its text-rights class and the claims that cite it.
2. **Screen 2 · 데모 편집 검토 (Demo review).**
   - Read the two fixed editorial questions and their authorship label `DEVELOPER_SESSION_EDITORIAL_TEMPLATE`.
   - The untrusted draft spec stays `NEEDS_REVIEW`.
   - Press **"두 질문 데모 검토 표시 (DEMO_MARK_REVIEWED)"**. The status bar turns **CURRENT**.
3. **Screen 3 · 방문자 탐험 (Visitor).**
   - For Q1 and Q2, choose an evidence quote and an option, then press the record button.
   - Only a neutral acknowledgement appears.
   - A trace ribbon shows source → question → choice → review.
4. **Screen 4 · 자료 변경 (Change).**
   - **"대상 기록의 상태 항목 바꾸기"** changes ACC-24's accession status from ACCESSIONED to LOAN_ONLY. Both questions are withdrawn (**STALE**) and the reason codes appear on screen 2. Review again: Q2 now quotes LOAN_ONLY.
   - **"대상 기록 권리 회수"** withdraws ACC-24's rights. Every quote and question disappears (**BLOCKED**), and the review button is disabled.
   - **"대상 기록 권리 복원"** restores the rights. The questions stay hidden (`RIGHTS_RESTORED_PENDING_REVIEW`) until a new review on screen 2.
5. **Screen 5 · Preview.**
   - The original quote-only preview of six fixed ARC scenarios.
   - It is withheld while any case holds a withdrawal.
6. **Same engine, other data.** Switch back to the ARC case on screen 1 and repeat steps 2–4. If the museum case still holds a withdrawal, its button says "(권리 보류 중)".
7. **Isolation (optional).** Open the app in a second browser profile. Nothing you did in the first profile appears there.

## If the app refuses to start

The page checks every data file against a frozen SHA-256 manifest before it uses it. If any check fails, the status bar names the cause and nothing else is shown. Reload once; if it persists, the files were changed or could not be loaded.
