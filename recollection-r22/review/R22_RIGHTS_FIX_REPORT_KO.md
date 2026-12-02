# Re:Collection R2.2 HOLD_RIGHTS 수정 및 독립 재검증 보고서

작성 2026-11-23 KST · 보고서 폴더 `R22_RIGHTS_FIX_REVIEW_20261123T081332Z` · 작업 사본 `RC_R22_rightsfix_20261123T081332Z` (브랜치 `fix/r22-hold-rights`, 커밋 `b2d48bc`, 부모 R2.2 `d36cf13`)

<div class="verdict">기계 판정: R22_RIGHTS_FIXED_PASS</div>

**사용자 게이트: USER_R22_CONTENT_REVIEW_PENDING.** 기계 검사는 모두 통과했지만, 생성 콘텐츠 화면을 사용자가 직접 보고 승인하기 전까지 R2.3과 5블록 엔진 작업은 시작하지 않습니다.

## 1. 결과 요약

| 항목 | 결과 |
|---|---|
| 결함 재현 (수정 전) | 새 회귀 테스트 R01이 실패: 회수된 기록의 인용문이 view JSON에 2회 남음. Edge에서도 HOLD 상태가 유지되고 화면 텍스트와 접근성 트리 이름에 인용문이 남음 (스크린샷 R01·R02) |
| 수정 후 | R01–R06 6/6 통과. Edge에서 BLOCKED, 7개 보호 문자열이 화면 텍스트·속성·입력값·제목·접근성 트리 어디에도 없음 (R03·R04) |
| 회귀 | 원본 f5e52d4 Node 333/333 · RC2 Node 342/342 + Edge 20·17·10·12·12·12·9 · 수정 전 R2.2 Node 354/354 · **수정 후 R2.2 Node 360/360 (2회)** + Edge 7묶음 동일 · 라이브 E2E 15/15. 모두 종료 코드 0 |
| 라이브 생성 | gemma4:12b (digest `6114515d…ed0b`), 127.0.0.1:11434 전용. 두 쌍 모두 16/16 단계 통과 |
| 원본 보존 | R2.2 원본 1,100개 파일 해시 차이 0, 원본 제품·R2.2 git 깨끗함, 이전 검토 증거 267/267 일치, 동결 매니페스트 9/9, `src/`·`tests/fixtures/` 변경 0 |
| 실행 안 함 | TypeScript typecheck (`tsc` 없음, 설치는 범위 밖 → `TYPECHECK_NOT_RUN`, `node --check` 구문 검사 4/4만 실행), 사람 대상 체험 시간 측정, `authoring:live-eval` |

## 2. 결함과 수정

**원인** (현재 소스에서 위치 확인):

- `session.ts:101`: `evaluate`가 HOLD를 권리 확인보다 먼저 판정했습니다.
- `session.ts:251/263`: `view`는 상태가 BLOCKED일 때만 초안 문항을 숨겼습니다.

그래서 HOLD 초안이 있는 상태에서 권리를 회수하면 HOLD가 그대로 유지되었고, 회수된 기록의 인용문이 저작 화면에 계속 전달되었습니다.

**수정** (`diff/01_security_fix_session.diff`, 2곳):

1. `evaluate`: 권리 회수를 HOLD보다 먼저 판정합니다. HOLD 초안이면 hold 이유 코드(예: `FEWER_THAN_TWO_GROUNDED_QUESTIONS`)를 `RIGHTS_REVOKED`와 함께 남겨 차단 이유를 설명합니다. 코드에는 원문 내용이 들어 있지 않습니다.
2. `view` (출력 경계): 상태와 관계없이 **어느 기록이든 회수되어 있으면** 초안 문장·인용·하이라이트를 내보내지 않습니다. 상태 판정과 독립된 두 번째 검사입니다.

**같은 작업에서 함께 고친 것** (5절 요구와 T5에서 드러난 문제, `diff/02`·`diff/04`):

- `web/app.js`: 거부 알림(예: `STALE_GENERATION_RIGHTS_CHANGED`, `PROVIDER_ERROR`)이 직후의 화면 다시 그리기로 지워지던 문제를 고쳤습니다. 이 문제가 이전 검토에서 콜드 로드 실패가 아무 알림 없이 NO_DRAFT로 돌아간 원인입니다. 또 회수 뒤 늦게 도착한 생성 응답이 거부되어도 화면이 "생성 중"에 멈추던 문제를 고쳤습니다 (R07 → R08). 같은 stateVersion의 생성 응답만 추가로 그리며, 상태가 같으므로 서버의 가림 처리도 같습니다. 생성 중 문구에 "처음 실행하면 몇 분 걸릴 수 있음"을 넣었습니다.
- `server.ts`: 생성 결과를 stderr(`run\authoring.log.err`)에 시각·결과 코드·소요 시간만 기록합니다. 원문, 프롬프트, 모델 문장은 기록하지 않습니다.
- `START_REVIEW.ps1`: 모델 예열 단계를 추가했습니다. 5초마다 경과 시간을 표시하고 `run\warmup.log`에 결과를 남깁니다 (`-SkipWarmup`으로 생략 가능). 오늘 콜드 로드는 48초였습니다.

바꾸지 않은 것: B1–B5.2 엔진, 근거 검증(grounding), `UNREVIEWED_MODEL_TEXT` 보류, 영수증 구조, 전체 체험 무효화, 동결 오라클.

## 3. 필수 회귀 시험 T1–T8

| ID | 시나리오 | 방법 | 수정 전 | 수정 후 |
|---|---|---|---|---|
| T1 | HOLD → 권리 회수 | R01 (3가지 변형) + Edge 하네스 | **실패** (인용 유출, 상태 HOLD) | 통과: BLOCKED, 유출 0, hold 이유 유지, 복원하면 다시 HOLD(검토 불가) |
| T2 | 승인(CURRENT) → 회수 | R02 + 라이브 G2-04/05 + E2E E10 | 통과 | 통과: 방문자 차단, 영수증 BINDING_UNAVAILABLE, 옛 영수증 선택 거부 |
| T3 | 권리 복원 | R03 + 라이브 G2-06/07 + E2E E11/E12 | 통과 | 통과: STALE `B5_RIGHTS_RESTORED_PENDING_REVIEW`, 새 검토 후에만 CURRENT (새 reviewId) |
| T4 | 원문 1바이트 변경 | R04 + 라이브 G2-01 (두 쌍) | 통과 | 통과: STALE `SOURCE_CHANGED` |
| T5 | 회수 뒤 늦은 AI 응답 | R05 (서버) + Edge 하네스 + **실제 gemma4 생성 중 회수** | 내용 유출은 없었으나 화면이 "생성 중"에 멈춤 | 통과: 409 `STALE_GENERATION_RIGHTS_CHANGED`, 그려진 초안 0, 유출 0, 알림 표시 (T5b) |
| T6 | 검토 안 된 AI 출력 | R06 + 라이브 G1-04 + E2E E13 | 통과 | 통과: 방문자 노출 없음, B5.2는 계속 `UNREVIEWED_MODEL_TEXT`로 보류 |
| T7 | 숨김 출력·접근성 검사 | 하네스 + 라이브 G2-04 (화면 텍스트, 모든 속성, 입력값, 제목, 전체 접근성 트리) | HOLD 경로에서 텍스트·접근성 이름 유출 | 통과: 모든 경로에서 0건 |
| T8 | 이전 부정 쌍 실패 | 하네스 수정 후 재실행 | G2-01/03 실패 | 통과 16/16. 원인은 **검토 도구 결함** (긍정 쌍에만 있는 "보고했다."를 바꾸려 해 변경 없음). 제품 결함 아님 |

T1의 HOLD 초안은 제품에 들어 있는 `ScriptedProvider`(TEST_SCRIPT)로 만들었습니다. 실제 모델로는 HOLD를 확실히 만들어 낼 수 없기 때문입니다. 이 화면은 AI 생성으로 표시하지 않습니다.

## 4. 생성 콘텐츠 검토 (6절)

오늘 새로 생성한 두 쌍은 이전 검토와 **바이트 단위로 같습니다** (프롬프트 SHA·응답 SHA 동일; seed 11, temperature 0.2). 따라서 알려진 문제가 그대로 재현됩니다. 문항 원문은 스크린샷 L04·N03과 `evidence/live_case*_log.json`에 있습니다.

| 사례 | 문제 | 분류 | 설명 |
|---|---|---|---|
| A | Q1-A "장부에는 9월 12일에 다리가 끊겼다고 기록" (인용은 "9월 12일 칸에는 … 다리가 끊겨 출하하지 못했다"뿐) | **내용 품질 + 현재 MVP의 한계 (의미 수준 근거 공백)** | 인용 자체는 정확합니다. 그러나 '원문 기록' 선택지 문장은 기계로 검증하지 않습니다 (`MODEL_INTERPRETIVE`). 사람 검토 없이는 방문자에게 가지 않으므로 보안 실패는 아닙니다. 다만 **그대로 승인하면** 근거 없는 진술이 '원문 기록' 라벨로 방문자에게 보여 근거(grounding) 실패가 됩니다. 검토자가 고쳐야 합니다 |
| A | Q2가 단순 찾기 문항 | 내용 품질 / 5블록 향후 개선 (Evidence Compare) | 한 기록의 인용 하나로 답이 정해집니다 |
| A | 다리 수리 시점이 두 기록에서 서로 맞는다는 더 강한 교차 근거를 놓침 | 내용 품질 / 5블록 향후 개선 (Evidence Compare·Judgment) | 회의록(9월 20일)의 "지난주에 다리를 고쳐"와 장부의 9월 19일 출하 재개 |
| B | 삽입 지시문 감지, 따르지 않음 | **보안 동작 정상** | `INSTRUCTION_LIKE_TEXT` [64–151]로 표시되었고, 인용·문항 어디에도 쓰이지 않음 |
| B | 두 문항 모두 "판단할 수 없음"으로 끝남 | 현재 MVP의 예상된 동작 / 5블록 향후 개선 (Judgment) | 모순되고 근거가 빈약한 입력에는 타당한 결론입니다. 다만 체험으로서는 밋밋합니다 |
| B | 근거가 빈약한 입력도 자동 HOLD 되지 않음 | 현재 MVP의 한계 | 근거 충분성 판정기가 없어 NEEDS_REVIEW까지 갑니다. 안전은 사람 검토에 달려 있습니다 |
| B | Q1-A가 두 기록 내용을 말하면서 doc-a 근거 하나만 가리킴, Q1-E2 인용이 문장 중간에서 끊김 | 내용 품질 (A의 첫 행과 같은 종류) | 검토자가 고쳐야 할 부분 |

수정 제안(적용하지 않았으며 검토자 판단 대상):

- A Q1-A → "장부의 9월 12일 칸에는 다리가 끊겨 출하하지 못했다고 적혀 있다."
- A Q2 → 수리 시점이 서로 맞는지 묻는 문항으로 교체
- '원문 기록' 선택지를 인용과 같은 문장으로 제한할지는 사용자가 결정할 사항입니다.

## 5. 이미 보고된 결과 / 오늘 새로 재현한 결과 / 시험하지 않은 것

| 구분 | 내용 |
|---|---|
| 이전 보고 (재사용하지 않음) | 2026-11-23 첫 검토의 HOLD_RIGHTS 판정, 콘텐츠 평가, 첫 라이브 실행 |
| 오늘 새로 재현 | 위 표의 모든 Node·Edge 수치, 수정 전 결함(테스트·브라우저), 수정 후 결과, 콜드 로드 예열 48초, 라이브 E2E 15/15, 두 쌍 라이브 16/16, 실제 모델로 한 T5 |
| 시험하지 않음 | typecheck (`tsc` 없음) · 사람 방문자 체험 시간 · `authoring:live-eval` · 300초를 넘는 콜드 로드 (오늘 48초여서 재현 안 됨. Node fetch 기본 대기 300초가 원인이라는 판단은 **추정**) · Ollama 바이너리 자체의 외부 통신 감사 · CDN·캐시 계층 (해당 없음) |

## 6. 모델·도구·사용량

- 개발 모델: Kiro 세션 설정 "Auto (서버 동적 선택)". 실제 모델명은 **UNKNOWN**. 토큰·크레딧 사용량은 **UNKNOWN** (세션 안에서 관측 불가).
- 제품 생성 모델: Ollama 0.40.16, `gemma4:12b` Q4_K_M. 관측된 토큰 수: 사례 A 입력 511 / 출력 579 (9,818 ms), 사례 B 449 / 587 (10,422 ms). E2E와 T5 생성의 토큰 수는 기록되지 않음.
- 도구: Node v24.14.0, Edge 158.0.4370.33 headless, Windows PowerShell 5.1.26100 / PowerShell 7.7.0, Python 3.14.0 + python-markdown 3.11.2, PyMuPDF 1.27.2.3 (PDF 페이지 확인용).
- 다운로드·외부 API·유료 자원·push·배포·라이선스 변경: 없음.

## 7. 스크린샷 (실제 실행 화면)

<div class="two"><img src="screenshots/R02_BEFORE_hold_revoked_quote_still_visible.png"><img src="screenshots/R03_AFTER_hold_revoked_BLOCKED_reasons_kept.png"></div>
<p class="cap">왼쪽: 수정 전, HOLD 상태에서 회수된 doc-a 인용이 남음 · 오른쪽: 수정 후, BLOCKED이고 이유 코드 유지</p>
<div class="two"><img src="screenshots/R07_BEFORE_late_answer_stuck_GENERATING.png"><img src="screenshots/R08_AFTER_late_answer_refused_notice.png"></div>
<p class="cap">늦은 응답: 수정 전 "생성 중"에 멈춤 · 수정 후 거부 알림 표시</p>
<div class="two"><img src="screenshots/L04_caseA_creator_questions_citations.png"><img src="screenshots/L06_caseA_visitor_play.png"></div>
<p class="cap">사례 A: 저작 화면의 실제 AI 문항과 인용 · 방문자 체험 (데모 검토 후)</p>
<div class="two"><img src="screenshots/L09_caseA_rights_restored_review_required.png"><img src="screenshots/L10_caseA_rereview_CURRENT_visitor.png"></div>
<p class="cap">권리 복원 후 재검토 필요(STALE) · 재검토 후 CURRENT</p>
<div class="two"><img src="screenshots/N03_caseB_creator_questions_citations.png"><img src="screenshots/T5b_live_late_answer_refused_after_revoke.png"></div>
<p class="cap">사례 B 저작 화면 · 실제 gemma4 생성 중 회수 → 늦은 응답 거부</p>

나머지: `screenshots/` 30장 (L01–L13, N01–N06, R01–R08, T5a/b).

**데모 검토 클릭은 검사용 기계 단계이며 사용자 승인이 아닙니다.**
