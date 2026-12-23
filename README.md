# Graph Draw

아키텍처와 워크플로우 다이어그램을 브라우저에서 그리고, 같은 그림을 Claude Code가 MCP로 함께 편집하는 로컬 도구입니다. 데이터는 이 컴퓨터의 `.graph-draw/` 폴더에만 저장됩니다.

## 실행

Node.js 22.18 이상이 필요합니다.

```sh
corepack enable
pnpm install
pnpm start
```

브라우저에서 http://127.0.0.1:4517 을 엽니다. 다이어그램은 이 폴더의 `.graph-draw/`에 저장됩니다.

| 파일 | 내용 |
|---|---|
| `<tabId>.json` | 다이어그램 하나. 탭을 닫아도 남습니다 |
| `opened-tabs-id.data` | 열린 탭의 순서와 활성 탭. 없으면 모든 다이어그램을 열어 다시 만듭니다 |

예전 버전의 `workflow.json`이 있으면 처음 실행할 때 첫 탭으로 복사하고 원본은 그대로 둡니다. 폴더에 직접 넣은 JSON 파일은 허브를 다시 시작하면 목록에 나타납니다. 파일 이름에는 영문, 숫자, `-`, `_`만 쓸 수 있습니다.

> Windows에서 `corepack enable`이 권한 오류로 실패하면 관리자 터미널에서 실행하거나, `npm install -g pnpm`으로 pnpm을 설치합니다.

## Claude Code 연결

허브를 실행해 둔 상태에서 한 번만 등록합니다.

```sh
claude mcp add --transport http graph-draw http://127.0.0.1:4517/mcp
```

이 명령은 실행한 폴더의 프로젝트에만 등록합니다. 모든 프로젝트에서 쓰려면 `--scope user`를 추가합니다. 그다음 "이 저장소의 구조를 graph-draw에 그려 줘"처럼 요청하면 됩니다.

Claude가 바꾼 내용은 브라우저에 바로 나타나고, 알림의 버튼으로 되돌릴 수 있습니다. 브라우저를 닫아 두어도 동작합니다.

| 도구 | 하는 일 |
|---|---|
| `list_tabs`, `create_tab`, `goto_tab`, `close_tab` | 탭 목록, 만들기, 이동(닫힌 탭은 다시 열기), 닫기 |
| `get_graph`, `export_workflow_json` | 읽기, 전체 JSON 내보내기 |
| `add_node`, `update_node`, `delete_node` | 노드와 그룹 편집 |
| `add_edge`, `update_edge`, `delete_edge` | 연결 편집 |
| `toggle_group_collapse` | 그룹 접기/펼치기 |
| `apply_auto_layout` | 전체 또는 그룹 안쪽 자동 정렬 |

탭 목록과 만들기를 뺀 모든 도구는 `tabId`를 받습니다. `goto_tab`에서는 필수이고, 나머지는 생략하면 현재 활성 탭에 적용됩니다.

## 조작

| 동작 | 방법 |
|---|---|
| 그래프 열기/닫기 | 왼쪽 목록이나 위쪽 탭을 눌러 열고 X로 닫기. 닫아도 파일은 남습니다 |
| 노드 추가 | 도구 막대를 누르거나 캔버스로 끌기, 빈 곳 더블클릭 |
| 글자 편집 | 노드나 엣지 더블클릭. Enter 확정, Shift+Enter 줄바꿈, Tab 다음 항목, Esc 취소 |
| 연결 | 노드 가장자리의 점을 끌어 다른 노드의 점에 놓기 |
| 연결 옮기기 | 엣지를 선택하고 끝의 손잡이 끌기 |
| 범위 선택 | 빈 곳에서 왼쪽 버튼으로 끌기. 그룹 안에서 시작하려면 Shift를 누른 채 끌기 |
| 화면 이동 | 오른쪽 버튼으로 끌기, 선택이 없을 때 방향키 |
| 노드 이동 | 끌기, 선택한 뒤 방향키 (Shift를 누르면 크게 이동) |
| 다음 노드 선택 | 노드를 선택한 뒤 Tab, 이전 노드는 Shift+Tab. Esc로 선택 해제 |
| 연결 추적 | 도구 막대의 버튼이나 T로 켜고 노드 선택. 오른쪽 목록을 누르면 그 노드로 이동 |
| 그룹에 넣기/빼기 | 노드를 그룹 안이나 밖으로 끌기 |
| 삭제 | Delete. 그룹 안의 노드까지 지우려면 Shift+Delete |
| 실행 취소, 다시 실행 | Ctrl+Z, Ctrl+Shift+Z |
| JSON 파일로 저장 | Ctrl+S |

## 설정

다른 폴더나 포트를 쓰려면 `pnpm build`를 한 번 실행한 뒤 허브를 직접 시작합니다.

```sh
node packages/mcp-server/src/main.ts --web apps/web/dist --dir ./my-diagrams --port 4600
```

허브는 `127.0.0.1`에서만 접속을 받고 다른 웹사이트의 요청을 거부합니다. 로그인 기능은 없으므로 이 컴퓨터의 다른 프로그램은 접속할 수 있습니다.

## 개발

```sh
pnpm dev        # 허브(4517)와 Vite 개발 서버(5173)를 함께 실행
pnpm typecheck
pnpm test       # 단위, 통합 테스트
pnpm test:e2e   # 설치된 Chrome으로 브라우저 테스트
```

설계와 동기화 규칙은 [ARCHITECTURE.md](ARCHITECTURE.md)에 있습니다.
