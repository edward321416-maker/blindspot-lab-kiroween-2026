# 02 — 시험 실행 기록 (명령, 종료 코드, 개수)

모든 실행은 2026-11-23 KST에 했습니다. `$D` = 보고서 폴더, `$W` = 작업 사본입니다. 회귀 스위트는 `$D\work\`의 일회용 사본에서 실행했습니다. 스위트가 저장소 안에 추적되지 않는 증거 파일을 쓰기 때문입니다.

## 회귀 스위트

| 대상 | 명령 | 종료 | 결과 | 과거 기준 |
|---|---|---|---|---|
| 원본 f5e52d4 (`work\ORIG_copy`) | `node --disable-warning=ExperimentalWarning --test --test-reporter=spec --test-reporter-destination=$D\evidence\node_original_f5e52d4.txt "tests/**/*.test.ts"` | 0 | 333/333 | 333 |
| 수정 전 R2.2 d36cf13 (`work\R22_BASE_copy`) | 같은 명령 → `node_R22_unfixed_d36cf13.txt` | 0 | 354/354 | 354 |
| RC2 (`work\RC2_copy`) | `pwsh -File $W\tools\run-suite.ps1 -Root work\RC2_copy -Out evidence\suite_RC2 -ToolList browser-qa,demo-qa,rights-qa,live-qa,museum-qa,static-qa,isolation-qa -NodeRuns 1` (run-suite sha256 `921ce55a…` = 원본과 동일) | 0 | Node 342/342 · Edge 20, 17, 10, 12, 12, 12, 9 (각 종료 0, 실패 0) | 342 · 20/17/10/12/12/12/9 |
| **수정 후 R2.2 b2d48bc** (`work\FIX_copy`) | 같은 스크립트, `-NodeRuns 2` → `evidence\suite_R22_fixed` | 0 | Node **360/360 ×2** (기존 354 + 새 R01–R06) · Edge 20, 17, 10, 12, 12, 12, 9 | 354 + 6 |
| 수정 후 라이브 E2E | `node tools/authoring/e2e-qa.ts --url http://127.0.0.1:8790/ --out $D\evidence\e2e_live` | 0 | 15/15 (첫 시도) | 15 |
| 구문 검사 (typecheck 아님) | `node --check` 4개 파일 | 0 ×4 | `evidence\syntax_check.txt` | – |
| TypeScript typecheck | – | – | **TYPECHECK_NOT_RUN**: `tsc` 없음, 프로젝트 의존성 0개, 다운로드 금지 | – |

건너뛴 테스트(skipped): 모든 스위트에서 0.

## 결함 재현 → 수정 확인

| 단계 | 명령 | 종료 | 결과 |
|---|---|---|---|
| 수정 전 회귀 테스트 | `node --test … tests/authoring/hold-rights.test.ts` (수정 전 코드) | **1** | 5/6, **R01 실패**: `actual: ['The night shift on Wednesday was cancelled.' ×2], expected: []` (`BEFORE_hold_rights_test.txt`) |
| 수정 후 | `node --test … hold-rights.test.ts authoring.test.ts` | 0 | 18/18 (`AFTER_hold_rights_test.txt`) |
| 브라우저 수정 전 | `node rights-browser.ts --repo $W\repo --tag BEFORE` | 0 (측정 도구) | 상태 HOLD, 유출 `text:` + `ax.name:` (`BEFORE_rights_browser.json`), 늦은 응답 뒤 상태 GENERATING에 멈춤 |
| 브라우저 수정 후 | `--tag AFTER` | 0 | BLOCKED, 유출 0, 이유 `RIGHTS_REVOKED, FEWER_THAN_TWO_GROUNDED_QUESTIONS`, 복원 → HOLD (검토 버튼 비활성), 늦은 응답 → NO_DRAFT + `STALE_GENERATION_RIGHTS_CHANGED` 알림, 그려진 초안 0 (`AFTER_rights_browser.json`) |
| 검토 프로브 (수정 코드 대상) | `node probe.ts` | 0 | 16/16 PASS (`probe_fixed_output.txt`). 이전 검토에서 실패한 P1이 통과. 이전의 P4_NONUNIQUE는 검토자 입력 오류였으므로 `DUPLICATE_EVIDENCE`로 이름과 기대값을 바로잡음 (진짜 중복 인용 검사는 P5) |

## 라이브 (실제 gemma4:12b, Edge 1440×900 / 390×844)

| 실행 | 명령 | 종료 | 결과 |
|---|---|---|---|
| 시작 + 예열 | `powershell.exe -File $W\START_REVIEW.ps1 -NoBrowser` (Windows PowerShell 5.1) | – | 5초 간격 진행 표시, `OK 48 s (load 47151 ms)`, 리스너는 127.0.0.1:11434/8790/8791만 (`listeners.txt`) |
| 사례 A | `node g1-driver.ts --pair positive` | 0 | 16/16 |
| 사례 B | `node g1-driver.ts --pair negative` | 0 | 16/16 (이전 14/16. 1바이트 변경 sha `1abb24dd…`→`d87c3c39…`) |
| T5 실제 모델 | `node live-late.ts` | 0 | 1,575 ms에 회수, 9,823 ms에 정리됨, NO_DRAFT, 알림 `STALE_GENERATION_RIGHTS_CHANGED`, 초안 0, 방문자 0, 유출 0 |
| 생성 결과 로그 | `run\authoring.log.err` | – | `OK NEEDS_REVIEW` ×3, `STALE_GENERATION_RIGHTS_CHANGED 9267 ms` (코드와 시간만) |

검사 위치: 서버 (`session.ts` 상태·가림, `server.ts` 늦은 응답 무효화와 Host/Origin/세션 검사) · 브라우저 (`app.js` textContent 출력, 버전 기준 그리기, CSP) · 시험 도구 (위 명령들). CDN·캐시 보호는 해당 없음이며 주장하지 않습니다.

## diff 정확성 확인

| 확인 | 명령 | 종료 | 결과 |
|---|---|---|---|
| 저장소 전체 diff | 깨끗한 d36cf13 복제본에서 `git apply --check` 후 `git apply diff/R22_RIGHTS_FIX_repo_full.diff` | 0, 0 | 적용한 4개 파일이 수정본과 SHA-256 동일 |
| 시작 스크립트 diff | 원본 `START_REVIEW.ps1` 사본에 `git apply -p1 diff/04_start_review_warmup.diff` | 0 | 수정본과 SHA-256 동일 |

처음 만든 diff 파일은 PowerShell이 git 출력을 콘솔 코드 페이지로 바꾸는 바람에 한글 줄이 깨져 있었습니다. PDF 페이지를 확인하다 발견했고, `git diff --output`으로 다시 만든 뒤 위와 같이 확인했습니다.

참고: `live_*_console.txt`의 한글이 깨져 보이는 것은 콘솔 파이프 인코딩 탓입니다. 원본 값은 UTF-8 JSON 로그(`live_case*_log.json`)에 있습니다.
