# 스코프 · 엔드포인트 대조: `read:jira-work` 하나로 충분한가

앱이 호출하는 Jira REST 경로 전부를 뽑아, 각 경로에 필요한 스코프와 실제 사용처를 대조했다. 목적은 두 가지다: **과다 스코프를 요구하지 않았는가**, 그리고 **부족한 스코프로 조용히 실패할 경로가 있는가**.

## 1. 호출 경로 (코드에서 추출)

`grep -n "route\`/rest" src/gateway.js` 결과 + `src/jira.js`의 `requestJira` 사용.

| # | 메서드 · 경로 | 무엇에 쓰나 | 스코프 | 근거 |
|---|---|---|---|---|
| 1 | `GET /rest/api/3/project/search?startAt=…&maxResults=50&orderBy=name&action=browse` | 프로젝트 목록(페이지네이션) | `read:jira-work` | Jira Cloud REST v3 "Get projects pagination": 이슈/프로젝트 데이터 읽기 |
| 2 | `GET /rest/api/3/project/{projectKey}/versions` | 버전 목록 + **버전 날짜(startDate/releaseDate)** | `read:jira-work` | "Get project versions" |
| 3 | `GET /rest/api/3/project/{projectKey}` | 프로젝트 이름/키 | `read:jira-work` | "Get project" |
| 4 | `GET /rest/api/3/field` | 스토리 포인트 필드 탐색(이름 기반, 시간 추적 제외) | `read:jira-work` | "Get fields" |
| 5 | `POST /rest/api/3/search/jql` | 이슈 검색(커서 페이지네이션, 최대 300건) | `read:jira-work` | "Search for issues using JQL (enhanced search)" |
| 6 | `GET /rest/dev-status/latest/issue/detail?issueId=…&applicationType=bitbucket&dataType=pullrequest` | 이슈별 PR 상태 | **없음(비공개 API)**: 아래 §4 | 사설 엔드포인트 |

결론: **1~5는 `read:jira-work`로 충족**되고, 쓰기(`write:jira-work`)·프로젝트 관리(`manage:*`)·사용자(`read:jira-user`)는 필요 없다. 매니페스트는 `read:jira-work` 하나만 선언한다. 최소 권한이다.

## 2. v3에서 새로 확인한 것: 버전 날짜

v2의 MCP 도구는 `projectKey`와 `versionId`만 받아 `{id, name}`만으로 스냅샷을 만들었다. 그 결과 **scope·duesweep 두 검사가 "비교할 릴리스 날짜 없음"으로 Skipped** 되고 같은 릴리스가 40/100으로 보였다. v3는 경로 #2로 날짜를 읽어(`gateway.resolveVersion`) 화면과 동일한 35/100을 만든다. `test/mcp.test.mjs`가 두 표면의 10개 검사 상태가 같은지 검사한다.

## 3. `asUser` vs `asApp`

| 호출자 | 경로 | 결과 |
|---|---|---|
| 페이지(사람) | `asUser().requestJira` | 그 사람의 권한으로 읽음 (권한 없으면 403 → 화면에 권한 메시지) |
| Rovo Studio 커스텀 에이전트 | `asUser()` | 사용자 컨텍스트 있음 → 동일 |
| 자동화 규칙·스케줄 실행 | `asUser()` 실패 → **`asApp()` 폴백** | 앱 설치 시 부여된 `read:jira-work`로 읽음(여전히 읽기 전용) |
| 권한 없는 사용자 | `asUser()` → 403 | 폴백하지 않음(권한 오류를 숨기지 않는다). `isMissingUserContext`가 403/404를 명시적으로 제외 |

## 4. 개발 정보(PR) 엔드포인트: 확인된 제약

`/rest/dev-status/latest/issue/detail`은 **Jira의 공개 REST API가 아니다.**

- Atlassian 개발자 커뮤니티(2024-03, 2024-12): Forge/Connect 앱에서 이 경로는 "private API"라 스코프가 없고, `401 Unauthorized; scope does not match`가 돌아온다. 대안으로 제시된 GraphQL `devInfoDetails`는 내부 스코프 `jira:atlassian-external`이 필요하며 이는 앱에 부여할 수 없다.
- Atlassian Jira Cloud scopes 문서(2026-12-16 갱신)의 classic scope 목록에 `jira:atlassian-external`은 없다.
- 따라서 **배포된 앱에서 PR 상태를 읽지 못할 가능성이 높다.**

v3의 처리(조용한 실패 금지):

1. 게이트웨이가 실패 원인을 이름 붙인 상태로 돌려준다: `development-information-not-available-to-apps`(401/403/"scope does not match"), `development-panel-endpoint-missing`(404), `development-panel-timeout`, 그 외 `development-panel-unavailable`.
2. 엔진은 그 상태에서 **`pullrequests` 검사를 `Skipped`** 로 두고 점수에서 제외한다. "PR이 없다"로 읽지 않는다.
3. 검사 상세 문구가 그대로 말한다: "This Jira site does not give apps development information, so pull request status cannot be read. Nothing is inferred from its absence — the check is skipped and left out of the score."
4. 테스트로 고정: `test/gateway.test.mjs`의 "a site that withholds development information yields a skipped check, not a pass".

이것은 v2 문서가 "PR 검사가 동작한다"고 단정한 부분을 **정정**하는 내용이다(README·Devpost·FAQ에 반영). 사이트가 개발 정보를 노출하는 경우(예: 앱에 허용된 환경)에는 그대로 동작하고, 노출하지 않으면 정직하게 빠진다.

## 5. 스코프를 늘리지 않은 이유

- `read:jira-user`: 담당자 이름은 이슈 응답의 `assignee.displayName`으로 이미 온다 → 불필요.
- `write:jira-work`: 앱은 Jira에 쓰지 않는다(제품 원칙 + 규칙상 이점 없음).
- `storage:app`: 호출 간 고객 데이터를 저장하지 않는다(Forge 런타임 규칙) → 불필요.
- `manage:*`: 설정을 읽거나 만들지 않는다.

최소 스코프는 심사자(관리자 설치)에게도 이점이다: 동의 화면에 "View Jira issue data" 하나만 뜬다.
