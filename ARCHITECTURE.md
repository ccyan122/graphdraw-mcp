# ARCHITECTURE

로컬에서 실행하는 인터랙티브 아키텍처/워크플로우 다이어그램 에디터와 MCP 연동 서버의 설계 문서.

- 상태: **확정**. Phase 1~4 완료
- 작성일: 2026-12-22
- 확정된 결정: [§10](#10-확정된-결정)

## 0. 핵심 설계 결정 요약

| # | 결정 | 이유 |
|---|---|---|
| D1 | **엣지의 `source`/`target`은 접기 때문에 절대 바뀌지 않는다.** 리라우팅된 엣지는 순수 함수 `projectGraph(doc)`의 출력일 뿐 저장하지 않는다. | 복원 로직이 없으므로 복원 버그도 없다. 펼치면 원본이 그대로 다시 보인다. |
| D2 | **허브 프로세스 하나가 유일한 기록자다.** MCP, WebSocket, 파일 저장이 모두 이 프로세스 안에 있다. | 두 프로세스가 같은 파일을 쓰면 서로의 변경을 덮어쓴다(§1.2). |
| D3 | 모든 변경은 **Op의 원자적 묶음(tx)** 으로 표현하고, 웹과 허브가 **같은 리듀서**를 쓴다. | 동기화, Undo/Redo, 오프라인 편집이 한 메커니즘으로 해결된다. |
| D4 | 자식 좌표는 **부모 기준 상대 좌표**이고, `parentId`와 `position`은 항상 함께 바뀐다. | 접힘, 그룹 이동 시 자식 좌표를 건드릴 필요가 없다. React Flow, ELK와 좌표계도 같다. |
| D5 | 노드의 **모양(`type`)과 의미 색상(`category`)을 분리**한다. | Archify의 "색은 의미를 나타내며 장식이 아니다" 원칙을 따른다. |

## 1. 레퍼런스 분석

실제 폴더명은 `_refs/`가 아니라 `.refs/`이며 `.gitignore`에 등록되어 있다. 코드는 복사하지 않고 패턴만 참고한다.
라이선스는 archify가 Apache-2.0/MIT, Flowchart_MCP가 Apache-2.0, StructSmith가 MIT다.

### 1.1 archify (`35b22303`): 시각 디자인

| 근거 | 차용할 패턴 | 우리 프로젝트 적용 |
|---|---|---|
| `DESIGN.md` Semantic Color Rule | 채도 있는 색은 모두 의미에 대응한다 | `category` 8종이 색을 결정한다. 임의 색상 선택기는 두지 않는다 |
| `DESIGN.md` One Voice Rule | JetBrains Mono 단일 서체, 위계는 굵기·크기·간격으로 표현 | 동일. 한글은 시스템 고딕으로 폴백 |
| `DESIGN.md` Flat-at-Rest Rule | 정지 상태는 1px 보더와 톤 차이만, 그림자는 떠 있는 요소에만 | 툴바, 메뉴, 드래그 중인 노드에만 그림자 |
| `assets/template.html:187~` | `data-theme`에 CSS 변수를 걸어 테마 전환 | 같은 방식. 토큰 값은 새로 정의 |
| `template.html` `--mask` | 반투명 카드 아래에 불투명 마스크를 깔아 엣지가 비치지 않게 함 | 노드 배경은 항상 불투명 합성색 |
| blueprint preset | 각진 모서리, 글로우 제거, 격자 대비 강화 | 기본 그리드를 도트/블루프린트 중 선택 |

버리는 것: HTML 생성 파이프라인, 스킬 구조, 뷰어 부가 기능.

### 1.2 Flowchart_MCP (`6c48ad9`): MCP와 캔버스 동기화

차용할 패턴:

- `store.ts`의 단일 변경 지점과 리스너 통지 구조
- 변경 결과로 ID를 돌려주는 MCP 도구 응답 형태
- MCP에서 지정하지 않은 값은 기본값으로 채우는 스키마 방식

코드에서 확인한, **반복하지 말아야 할 문제**:

| 문제 | 위치 | 우리 설계의 대응 |
|---|---|---|
| MCP 프로세스와 웹 서버 프로세스가 같은 JSON 파일을 각자의 메모리 사본으로 통째로 덮어쓴다 | `store.ts:68`, `web-server-standalone.ts:31` | D2 단일 기록자 |
| 변경 감지가 500ms 파일 폴링이다 | `web-server-standalone.ts:41` | 같은 프로세스 안에서 즉시 브로드캐스트 |
| 웹이 저장 후 "다음 WS 메시지 하나"를 출처 확인 없이 버린다. 그 메시지가 MCP 변경이면 유실된다 | `App.tsx:208`, `:241` | `txId`로 자기 변경의 에코만 식별 |
| 웹이 그래프 전체를 전송해 그 사이의 MCP 변경을 지운다 | `App.tsx:241~` | 바뀐 필드만 Op로 전송 |
| 자동 정렬이 노드 수만큼 저장과 통지를 반복한다 | `tools/index.ts:232` | 정렬 결과 전체가 tx 1개 |

### 1.3 StructSmith (`bb84f23`): 데이터 모델과 로컬 퍼스트

| 근거 | 차용할 패턴 | 우리 프로젝트 적용 |
|---|---|---|
| `domain/src/implied.ts` | 숨은 끝점을 보이는 조상으로 끌어올리고 병합 | `projectGraph`의 기반 아이디어. 접힘 상태, 배지, 내부 엣지 집계를 추가 |
| `web/.../canvas/graph.ts:89` | 모델에서 React Flow로 가는 변환 지점을 하나로 제한 | `toFlow()` 하나만 둔다 |
| `domain/src/context.ts:56,89` | `expectedRevision` 검사, 원자적 변경, 커밋 후 이벤트 발행 | tx 처리 순서에 동일 적용 |
| `contracts/src/operations.ts` | `discriminatedUnion("op")` 기반 원자적 배치 | Op 8종으로 축소 |
| `contracts/src/model.ts:229` | Zod 4는 optional 필드에도 default를 적용하므로 patch 스키마에 default를 넣으면 안 된다 | 저장/patch 스키마에는 default를 두지 않고 생성 함수에서만 채움 |
| `domain/src/layout.ts:107` | 엣지 라벨 크기를 레이아웃에 미리 반영 | ELK 엣지 라벨에 추정 크기 전달 |

`layout.ts:256`에는 dagre의 compound 모드가 형제 클러스터의 노드를 뒤섞는다는 주석과 우회 구현이 있다. `elkjs`를 쓰기로 한 결정을 뒷받침하는 근거다.

버리는 것: SQLite/Drizzle, 스냅샷 테이블, View/Boundary 이중 계층, 내장 채팅, i18n.

## 2. 시스템 구성

```
 Claude Code ──HTTP /mcp──┐
                          ▼
                 ┌─────────────────────────────┐
                 │ 허브 (packages/mcp-server)  │      .graph-draw/
                 │  tx 큐 → 리듀서 → 저장 ─────┼────▶ (원자적 교체)
                 │        └→ WS 브로드캐스트   │
                 └──────────────▲──────────────┘
                                │ WebSocket /ws
                 ┌──────────────▼──────────────┐
                 │ 웹 에디터 (apps/web)        │
                 │  confirmed + pending → 화면 │────▶ localStorage
                 └─────────────────────────────┘
```

- 개발 중에는 `pnpm dev`가 허브(4517)와 Vite(5173)를 함께 띄운다. 문서는 루트의 `.graph-draw/`에 저장되고, 하나가 종료되면 나머지도 종료된다.
- 허브는 `127.0.0.1:4517`에만 바인딩한다. `/mcp`(Streamable HTTP, stateless), `/ws`, 빌드된 웹 정적 파일을 함께 제공한다.
- 웹 에디터가 닫혀 있어도 MCP는 정상 동작한다. 레이아웃 계산에 DOM이 필요 없도록 노드 크기를 문서에 저장한다.
- 허브 하나는 문서 폴더 하나를 담당한다. `<tabId>.json`이 문서 하나이고, `opened-tabs-id.data`에 `{ active, opened }`를 저장한다. 탭을 닫으면 목록에서만 빠지고 파일은 남는다.
- 활성 탭은 허브에 하나만 있고 모든 브라우저 창이 함께 따라간다. 창마다 다르면 MCP 도구의 기본 대상이 모호해지기 때문이다.
- `tabId`는 문서의 `id`와 다르다. JSON을 열면(`doc.replace`) 문서 `id`가 바뀌지만 탭과 파일 이름은 그대로다.
- 브라우저의 다른 사이트가 로컬 허브에 접근하지 못하도록 `/ws`와 `/mcp`에서 `Host`와 `Origin`을 허용 목록으로 검사한다. `Origin`이 없는 요청(CLI)은 허용한다.

### 2.1 디렉토리 구조

```
graph-draw-tool/
├─ ARCHITECTURE.md
├─ package.json                  # dev / build / test / typecheck 스크립트
├─ pnpm-workspace.yaml
├─ tsconfig.base.json
├─ apps/
│  └─ web/
│     ├─ index.html
│     ├─ vite.config.ts
│     ├─ e2e/                    # Playwright 시나리오
│     └─ src/
│        ├─ main.tsx
│        ├─ App.tsx
│        ├─ theme.css            # 디자인 토큰, Tailwind 테마 연결
│        ├─ store.ts             # 문서, dispatch(ops), Undo/Redo, 선택·테마 등 화면 상태
│        ├─ persist.ts           # localStorage 복원과 자동 저장
│        ├─ replica.ts           # 확정본 + 보낼 변경 → 화면 문서 (순수 함수)
│        ├─ socket.ts            # 연결, 재접속, 전송, 거부 처리
│        ├─ useDraft.ts          # 입력 중 원격 변경을 막는 입력창
│        ├─ actions.ts           # 추가, 삭제, 접기, 정렬, 파일 열기/저장
│        ├─ category.tsx         # 분류별 이름과 아이콘
│        ├─ canvas/
│        │  ├─ Canvas.tsx
│        │  ├─ toFlow.ts         # ProjectedGraph → React Flow (유일한 변환 지점)
│        │  ├─ place.ts          # 그룹 넣기/빼기 판정과 좌표 변환
│        │  ├─ route.ts          # 엣지 경로, 노드 회피, 라벨 위치
│        │  ├─ search.ts         # 노드 검색
│        │  ├─ lit.ts            # 연결 추적에서 강조할 노드와 엣지
│        │  ├─ fit.ts            # 말줄임 줄 수와 태그 수
│        │  ├─ NodeCard.tsx      # 일반 노드 5종
│        │  ├─ GroupCard.tsx
│        │  ├─ LinkEdge.tsx
│        │  └─ TextEditor.tsx    # 인라인 편집
│        └─ panels/              # Toolbar, Inspector, TracePanel, Search, Tabs(사이드바와 탭 막대)
└─ packages/
   ├─ shared-schema/             # 순수 TypeScript. DOM/Node API 사용 금지
   │  └─ src/
   │     ├─ schema.ts            # §3.1
   │     ├─ ops.ts               # §3.2
   │     ├─ protocol.ts          # §3.3
   │     ├─ create.ts            # 기본값 채우기, ID 생성
   │     ├─ reduce.ts            # applyTx(doc, ops) → { doc, inverse }
   │     ├─ project.ts           # §4 projectGraph
   │     ├─ trace.ts             # 노드에서 들어오고 나가는 연결 탐색
   │     └─ layout.ts            # §5 elkjs 입력/출력 변환
   └─ mcp-server/
      └─ src/
         ├─ main.ts              # CLI 인자, 시작과 종료
         ├─ server.ts            # HTTP 서버, Host/Origin 검사
         ├─ workspace.ts         # 문서 폴더, 열린 탭과 활성 탭, 예전 파일 복사
         ├─ hub.ts               # 탭 하나의 tx 큐, 리비전, 중복 tx 판별, 브로드캐스트
         ├─ file.ts              # 원자적 저장, 외부 수정 감지
         ├─ ws.ts
         ├─ arrange.ts           # 좌표 없는 노드의 자리, 그룹 확대, 이웃 밀어내기
         ├─ analyze.py           # 파이썬 코드의 정의와 호출 분석. 표준 라이브러리만 사용
         ├─ python.ts            # analyze.py 실행, 접힌 지도로 변환
         └─ mcp.ts               # 도구 등록. SDK를 import하는 유일한 파일
```

### 2.2 확인한 라이브러리 버전 (2026-12-22, npm)

| 패키지 | 버전 | 비고 |
|---|---|---|
| `@xyflow/react` | 13.1.0 | "v12+" 조건 충족. v13은 `applyNodeChanges` 대신 `changes.applyTo()`를 쓰고 노드 배열의 부모 우선 순서 제약이 없다 |
| `@modelcontextprotocol/sdk` | 1.32.3 | 지정 스택 그대로 v1 사용. v2는 `@modelcontextprotocol/server` 등으로 분리되어 있어 교체 범위를 `mcp.ts`로 한정 |
| `react` / `zustand` / `elkjs` | 19.3.1 / 5.1.1 / 0.12.2 | |
| `zod` / `ws` | 4.6.7 / 8.23.4 | |
| `vite` / `tailwindcss` | 8.4.5 / 4.3.5 | |
| `vitest` / `@playwright/test` | 5.1.2 / 1.66.1 | 개발 의존성 |

Node 22.18 이상이 필요하다(TypeScript 소스를 빌드 없이 실행). pnpm은 `corepack enable`로 활성화하며, `Program Files`에 쓸 권한이 없으면 `corepack enable --install-directory <PATH에 있는 폴더> pnpm`을 쓴다.

## 3. `packages/shared-schema`

아래 코드 블록은 설계 시점의 정의이며, 구현 후에는 `packages/shared-schema/src`가 기준이다. 저장 스키마에는 `default`를 두지 않는다.

### 3.1 문서 모델: Node, Edge, Group, Workflow

```ts
// schema.ts
import { z } from "zod";

export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const Point = z.strictObject({ x: z.number(), y: z.number() });
export const Size = z.strictObject({
  width: z.number().min(40).max(1_000_000),
  height: z.number().min(24).max(1_000_000),
});

/** 의미 분류. 색상은 오직 이 값으로 결정된다. */
export const Category = z.enum([
  "neutral", "frontend", "backend", "data",
  "infra", "security", "messaging", "external",
]);
export const Side = z.enum(["top", "right", "bottom", "left"]);

/** 노드와 엣지가 공유하는, 더블클릭으로 편집하는 텍스트 */
const text = {
  label: z.string().max(500),
  subtext: z.string().max(2_000),
  tags: z.array(z.string().min(1).max(40)).max(20),
};

const nodeBase = {
  id: Id,
  ...text,
  category: Category,
  /** 소속 그룹. 최상위면 null */
  parentId: Id.nullable(),
  /** 부모 그룹의 좌상단 기준 상대 좌표. 최상위면 캔버스 좌표 */
  position: Point,
  /** 그룹은 "펼친 상태"의 크기. 접어도 이 값은 바뀌지 않는다 */
  size: Size,
};

export const LeafType = z.enum(["process", "decision", "database", "service", "note"]);

export const LeafNode = z.strictObject({ type: LeafType, ...nodeBase });
export const GroupNode = z.strictObject({
  type: z.literal("group"),
  ...nodeBase,
  collapsed: z.boolean(),
});
export const GraphNode = z.discriminatedUnion("type", [LeafNode, GroupNode]);

export const GraphEdge = z.strictObject({
  id: Id,
  ...text,
  /** 사용자가 연결한 실제 끝점. 접기/펼치기로는 절대 바뀌지 않는다 */
  source: Id,
  target: Id,
  /** 고정한 연결 면. null이면 위치에 따라 자동 선택 */
  sourceSide: Side.nullable(),
  targetSide: Side.nullable(),
  line: z.enum(["solid", "dashed", "dotted"]),
  arrow: z.enum(["none", "end", "both"]),
});

const WorkflowShape = z.strictObject({
  schemaVersion: z.literal(1),
  id: Id,
  title: z.string().min(1).max(200),
  /** 자동 정렬 방향 */
  direction: z.enum(["RIGHT", "DOWN"]),
  /** tx가 적용될 때마다 1씩 증가 */
  revision: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
  /** 배열 순서가 곧 겹침 순서다 */
  nodes: z.array(GraphNode).max(5_000),
  edges: z.array(GraphEdge).max(10_000),
});

export const Workflow = WorkflowShape.superRefine((doc, ctx) => {
  const fail = (message: string, path: (string | number)[]) =>
    ctx.addIssue({ code: "custom", message, path });

  const nodes = new Map(doc.nodes.map((n) => [n.id, n]));
  const ids = new Set<string>();
  for (const [key, items] of [["nodes", doc.nodes], ["edges", doc.edges]] as const) {
    items.forEach((item, i) => {
      if (ids.has(item.id)) fail(`중복 ID: ${item.id}`, [key, i, "id"]);
      ids.add(item.id);
    });
  }
  doc.nodes.forEach((node, i) => {
    if (node.parentId !== null && nodes.get(node.parentId)?.type !== "group") {
      fail(`부모가 그룹이 아님: ${node.parentId}`, ["nodes", i, "parentId"]);
    }
    const seen = new Set([node.id]);
    for (let p = node.parentId; p !== null; p = nodes.get(p)?.parentId ?? null) {
      if (seen.has(p)) {
        fail(`순환 포함 관계: ${node.id}`, ["nodes", i, "parentId"]);
        break;
      }
      seen.add(p);
    }
  });
  doc.edges.forEach((edge, i) => {
    for (const end of ["source", "target"] as const) {
      if (!nodes.has(edge[end])) fail(`없는 노드: ${edge[end]}`, ["edges", i, end]);
    }
  });
});

export type GraphNode = z.infer<typeof GraphNode>;
export type GroupNode = z.infer<typeof GroupNode>;
export type GraphEdge = z.infer<typeof GraphEdge>;
export type Workflow = z.infer<typeof Workflow>;
export type Side = z.infer<typeof Side>;
export type Size = z.infer<typeof Size>;

/** 접힌 그룹의 표시 크기. 레이아웃과 렌더링이 함께 사용한다 */
export const COLLAPSED_SIZE: Size = { width: 220, height: 64 };
```

설계 메모:

- `collapsed`는 공유 문서 상태다. MCP의 `toggle_group_collapse` 결과가 웹에 보여야 하기 때문이다.
- 테마, 뷰포트, 선택 상태는 개인 설정이므로 문서에 넣지 않는다.
- Zod는 파일 열기, WS 수신, MCP 입력이라는 신뢰 경계에서 실행한다. 리듀서는 같은 불변식을 Op 단위로 검사한다.

### 3.2 변경 단위: Op

```ts
// ops.ts
import { z } from "zod";
import { Category, GraphEdge, GraphNode, Id, LeafType, Point, Size, Workflow } from "./schema.ts";

const NodePatch = z.strictObject({
  label: GraphEdge.shape.label,
  subtext: GraphEdge.shape.subtext,
  tags: GraphEdge.shape.tags,
  category: Category,
  size: Size,
  /** 일반 노드끼리만 변경 가능. 그룹과 일반 노드 사이의 변환은 거부 */
  type: LeafType,
  /** 그룹 전용 */
  collapsed: z.boolean(),
}).partial();

const EdgePatch = GraphEdge.omit({ id: true }).partial();

export const Op = z.discriminatedUnion("op", [
  /** index는 삭제를 되돌릴 때 겹침 순서를 복원하기 위한 값 */
  z.strictObject({ op: z.literal("node.add"), node: GraphNode, index: z.number().int().nonnegative().optional() }),
  z.strictObject({ op: z.literal("node.update"), id: Id, patch: NodePatch }),
  /** 상대 좌표는 부모 없이는 의미가 없으므로 부모와 좌표를 항상 함께 지정 */
  z.strictObject({ op: z.literal("node.place"), id: Id, parentId: Id.nullable(), position: Point }),
  /** promote: 자식을 한 단계 위로 올림. cascade: 자손까지 삭제. 연결된 엣지는 함께 삭제 */
  z.strictObject({ op: z.literal("node.delete"), id: Id, children: z.enum(["promote", "cascade"]) }),
  z.strictObject({ op: z.literal("edge.add"), edge: GraphEdge, index: z.number().int().nonnegative().optional() }),
  z.strictObject({ op: z.literal("edge.update"), id: Id, patch: EdgePatch }),
  z.strictObject({ op: z.literal("edge.delete"), id: Id }),
  /** 계산 도중 삭제되거나 부모가 바뀐 노드의 항목은 오류 없이 건너뜀 */
  z.strictObject({
    op: z.literal("layout.apply"),
    entries: z.array(z.strictObject({
      id: Id, parentId: Id.nullable(), position: Point, size: Size.optional(),
    })).max(5_000),
  }),
  z.strictObject({
    op: z.literal("doc.update"),
    patch: z.strictObject({
      title: z.string().min(1).max(200),
      direction: z.enum(["RIGHT", "DOWN"]),
    }).partial(),
  }),
  /** 파일 열기 */
  z.strictObject({ op: z.literal("doc.replace"), doc: Workflow }),
]);
export type Op = z.infer<typeof Op>;
```

리듀서 `applyTx(doc, ops)`의 계약:

1. 전부 적용되거나 전혀 적용되지 않는다. 실패하면 `{ code, message, opIndex }`를 반환한다.
2. 성공하면 새 문서와 `inverse: Op[]`를 함께 반환한다. `inverse`는 Undo와 "MCP 변경 되돌리기"가 사용한다.
3. 시간, 난수, 환경에 의존하지 않는다. ID, `revision`, `updatedAt`은 호출자가 정한다. `doc.replace`도 현재 `revision`을 유지한다.

### 3.3 WebSocket 프로토콜

```ts
// protocol.ts
import { z } from "zod";
import { Op } from "./ops.ts";
import { Id, Workflow } from "./schema.ts";

export const PROTOCOL = 2;
/** 대량 삭제의 역방향 tx도 담을 수 있는 크기 */
export const Ops = z.array(Op).min(1).max(20_000);
const Origin = z.strictObject({ kind: z.enum(["web", "mcp"]), clientId: Id });
const Revision = z.number().int().nonnegative();

export const ErrorCode = z.enum([
  "NOT_FOUND", "DUPLICATE_ID", "INVALID_PARENT", "CYCLE",
  "TYPE_MISMATCH", "LIMIT_EXCEEDED", "REVISION_CONFLICT", "INVALID_MESSAGE", "PERSIST_FAILED",
]);

/** docId는 탭의 파일이 다른 문서로 바뀌었는지 알아내는 데 쓴다 */
const Tab = z.strictObject({ tabId: Id, docId: Id, title: z.string(), opened: z.boolean() });
export const Tabs = z.strictObject({ active: Id, items: z.array(Tab) });

export const ClientMessage = z.discriminatedUnion("t", [
  z.strictObject({ t: z.literal("hello"), protocol: z.literal(PROTOCOL), clientId: Id }),
  z.strictObject({ t: z.literal("tx"), tabId: Id, txId: Id, label: z.string().max(200), ops: Ops }),
  /** doc을 생략하면 빈 문서 */
  z.strictObject({ t: z.literal("tab.create"), doc: Workflow.optional() }),
  z.strictObject({ t: z.literal("tab.goto"), tabId: Id }),
  z.strictObject({ t: z.literal("tab.close"), tabId: Id }),
]);

export const ServerMessage = z.discriminatedUnion("t", [
  /** hello의 답. 활성 탭이 바뀌었을 때도 온다 */
  z.strictObject({ t: z.literal("welcome"), protocol: z.literal(PROTOCOL), tabId: Id, doc: Workflow, tabs: Tabs }),
  z.strictObject({ t: z.literal("tabs"), tabs: Tabs }),
  /** 탭을 만들거나 바꾸거나 닫지 못했다 */
  z.strictObject({ t: z.literal("failed"), message: z.string() }),
  z.strictObject({
    t: z.literal("applied"), tabId: Id, txId: Id, revision: Revision, updatedAt: z.iso.datetime(),
    origin: Origin, label: z.string().max(200), ops: Ops,
  }),
  z.strictObject({
    t: z.literal("rejected"), txId: Id, code: ErrorCode,
    message: z.string(), opIndex: z.number().int().nullable(),
  }),
]);
export type Tabs = z.infer<typeof Tabs>;
export type ErrorCode = z.infer<typeof ErrorCode>;
export type ClientMessage = z.infer<typeof ClientMessage>;
export type ServerMessage = z.infer<typeof ServerMessage>;
```

## 4. 접기/펼치기와 엣지 리라우팅

### 4.1 투영 데이터 구조와 알고리즘

화면과 ELK는 저장된 문서가 아니라 `projectGraph(doc)`의 결과만 본다.

```ts
// project.ts
import type { GraphEdge, GraphNode, Workflow } from "./schema.ts";
import { COLLAPSED_SIZE, type Size } from "./schema.ts";

export interface ProjectedNode {
  node: GraphNode;
  /** 접힌 그룹은 COLLAPSED_SIZE, 그 외는 node.size */
  displaySize: Size;
  /** 접힌 그룹의 요약 배지. 접히지 않았으면 null */
  summary: { hiddenNodes: number; hiddenEdges: number } | null;
}

export interface ProjectedEdge {
  /** 원본 하나를 대표하면 원본 ID, 묶음이면 "bundle:<source>:<target>" */
  id: string;
  /** 화면에 실제로 연결되는 노드 */
  source: string;
  target: string;
  /** 대표하는 원본 엣지. 2개 이상이면 개수 배지를 표시 */
  members: GraphEdge[];
  /** 접힌 그룹으로 옮겨진 끝점. 옮겨진 쪽은 고정된 연결 면을 무시 */
  rerouted: { source: boolean; target: boolean };
  /** 같은 두 노드 사이의 엣지를 벌려 그리기 위한 순번 */
  lane: { index: number; count: number };
}

export interface ProjectedGraph {
  nodes: ProjectedNode[];
  edges: ProjectedEdge[];
}

export function projectGraph(doc: Pick<Workflow, "nodes" | "edges">): ProjectedGraph {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));

  /** 가장 바깥쪽의 접힌 조상. 없으면 자기 자신 */
  const anchors = new Map<string, string>();
  for (const node of doc.nodes) {
    let anchor = node.id;
    for (let p = node.parentId; p !== null; ) {
      const parent = byId.get(p)!;
      if (parent.type === "group" && parent.collapsed) anchor = parent.id;
      p = parent.parentId;
    }
    anchors.set(node.id, anchor);
  }

  const hiddenNodes = new Map<string, number>();
  const hiddenEdges = new Map<string, number>();
  const bump = (map: Map<string, number>, id: string) => map.set(id, (map.get(id) ?? 0) + 1);
  for (const [id, anchor] of anchors) if (id !== anchor) bump(hiddenNodes, anchor);

  const edges = new Map<string, ProjectedEdge>();
  for (const edge of doc.edges) {
    const source = anchors.get(edge.source)!;
    const target = anchors.get(edge.target)!;
    const rerouted = { source: source !== edge.source, target: target !== edge.target };
    const moved = rerouted.source || rerouted.target;
    if (moved && source === target) {
      bump(hiddenEdges, source); // 양 끝이 같은 접힌 그룹 안에 있음
      continue;
    }
    const key = moved ? `bundle:${source}:${target}` : edge.id;
    const bundle = edges.get(key);
    if (bundle) {
      bundle.members.push(edge);
      bundle.rerouted.source ||= rerouted.source;
      bundle.rerouted.target ||= rerouted.target;
    } else {
      edges.set(key, { id: key, source, target, members: [edge], rerouted, lane: { index: 0, count: 1 } });
    }
  }

  const lanes = new Map<string, ProjectedEdge[]>();
  for (const edge of edges.values()) {
    if (edge.members.length === 1) edge.id = edge.members[0]!.id;
    const pair = [edge.source, edge.target].sort().join(":");
    lanes.set(pair, [...(lanes.get(pair) ?? []), edge]);
  }
  for (const group of lanes.values()) {
    group.forEach((edge, index) => { edge.lane = { index, count: group.length }; });
  }

  return {
    nodes: doc.nodes
      .filter((node) => anchors.get(node.id) === node.id)
      .map((node) => {
        const collapsed = node.type === "group" && node.collapsed;
        return {
          node,
          displaySize: collapsed ? COLLAPSED_SIZE : node.size,
          summary: collapsed
            ? { hiddenNodes: hiddenNodes.get(node.id) ?? 0, hiddenEdges: hiddenEdges.get(node.id) ?? 0 }
            : null,
        };
      }),
    edges: [...edges.values()],
  };
}
```

### 4.2 동작 예시

원본: `API(그룹) ⊃ {auth, orders}`이고 엣지는 `web→auth`, `web→orders`, `auth→orders`, `orders→db`.

| 상태 | 화면의 엣지 |
|---|---|
| 펼침 | 원본 4개 그대로 |
| `API` 접힘 | `web→API` (배지 **2**), `orders→db`가 `API→db`로 표시(원본 라벨 유지), 내부 엣지 1개는 요약 배지에 집계 |
| 바깥 그룹도 접힘 | 모든 끝점이 가장 바깥의 접힌 그룹으로 이동 |
| 다시 펼침 | 원본 4개 그대로. 안쪽 그룹의 접힘 상태도 유지 |

### 4.3 편집 규칙

- **일반 엣지:** 선택하면 양 끝에 손잡이가 나타나고, 끌어서 다른 노드로 재연결한다(`edge.update`). 같은 노드의 다른 연결점에 놓으면 그 면에 고정한다. 새로 만든 연결의 면은 자동이다. 라벨과 스타일은 유지된다.
- **리라우팅된 엣지 하나:** 라벨은 편집할 수 있고 원본에 반영된다. 끝점 재연결은 막는다.
- **묶음 엣지:** 읽기 전용. 클릭하면 인스펙터에 원본 목록이 나온다. 삭제하려면 그룹을 펼치거나 목록에서 고른다.
- **접힌 그룹에 새로 연결:** 그룹 자체를 끝점으로 하는 엣지가 된다.

### 4.4 그룹에 넣기/빼기

1. 드래그 중 좌표는 `ui` 스토어에만 둔다. 놓는 순간 tx 하나로 커밋한다.
2. 노드 중심점을 포함하는 가장 안쪽의 펼친 그룹이 새 부모다. 자기 자신, 자기 자손, 접힌 그룹은 제외한다.
3. 절대 좌표를 새 부모 기준 상대 좌표로 바꿔 `node.place`를 만든다. 화면상 위치는 변하지 않는다.
4. 자식이 그룹의 오른쪽/아래 경계를 넘으면 같은 tx에서 그룹 크기를 늘린다. 헤더나 왼쪽 여백을 침범하면 안쪽으로 밀어 넣는다.
5. React Flow의 `extent: "parent"`는 쓰지 않는다. 자식을 밖으로 끌어낼 수 없게 되기 때문이다.

### 4.5 펼칠 때의 겹침과 "원래 위치 복원"

두 요구사항이 충돌할 수 있다. 그룹이 접힌 동안 빈 자리에 다른 노드가 놓이면, 펼칠 때 원위치 복원과 겹침 방지를 모두 만족할 수 없다. 우선순위는 다음과 같다.

1. **그룹 내부의 상대 위치와 크기는 언제나 그대로 복원한다.**
2. 접을 때는 주변 노드를 움직이지 않는다.
3. 펼칠 때 형제 노드와 겹치지 않으면 아무것도 움직이지 않는다.
4. 겹칠 때만 해당 계층의 형제들을 민다. 펼친 그룹은 제자리에 두고, 각 형제는 내부를 고정한 한 덩어리로 취급한다.
   - 원래 오른쪽에 있던 형제는 모두 같은 거리만큼 오른쪽으로 밀어 세로줄을 유지한다.
   - 그래도 겹치는 형제는 위에서부터 차례로, 겹치지 않을 때까지 아래로 민다. 왼쪽이나 위로는 움직이지 않는다.
   - 부모가 커져 또 겹치면 한 단계 위에서 반복한다.
5. 접힘 변경과 위치 이동을 tx 하나로 묶어 Undo 한 번에 되돌린다.

## 5. 자동 레이아웃 (`elkjs`)

`layoutGraph(elk, doc, options)`는 `layout.apply` Op를 반환하는 비동기 함수다. ELK 인스턴스는 호출자가 넘긴다. 웹은 `workerUrl`을 지정해 계산을 Web Worker로 보내고, 허브는 Node용 기본 인스턴스를 쓴다. 나머지 코드는 같다.

```ts
// layout.ts의 옵션 (이름은 구현과 다름)
export const ROOT_OPTIONS = (direction: "RIGHT" | "DOWN") => ({
  "elk.algorithm": "layered",
  "elk.direction": direction,
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "48",
  "elk.layered.spacing.nodeNodeBetweenLayers": "88",
});
/** 상단은 그룹 헤더 높이를 포함 */
/** ELK는 간격을 하위 그룹에 물려주지 않으므로 위의 spacing 두 항목도 그룹마다 함께 지정한다 */
export const GROUP_OPTIONS = { "elk.padding": "[top=64,left=24,bottom=24,right=24]" };
```

- **입력은 투영된 그래프다.** 접힌 그룹은 `COLLAPSED_SIZE`의 단일 노드로 들어간다. 숨은 자식은 입력에도 결과에도 없으므로 좌표가 보존된다.
- **펼칠 때는 ELK를 쓰지 않는다.** `layered`는 형제의 상하좌우 순서를 26~41% 뒤집었다. `sporeOverlap`은 노드 410개짜리 호출 지도에서 겹침을 남겼고, 사방으로 밀어 모두 펼친 면적이 지금 방식의 약 두 배였다.
- 노드 200개, 중첩 그룹 20개의 전체 정렬은 이 PC에서 최대 약 1초 걸렸다. 웹은 Worker라 화면이 멈추지 않지만, 허브는 그동안 다른 tx가 대기한다. 실제로 불편하면 허브에서도 Worker로 옮긴다.
- 묶음 엣지는 한 번만 넣고, 라벨 크기는 글자 수로 추정해 전달한다.
- ELK의 자식 좌표는 부모 기준이므로 변환 없이 `position`에 저장한다.
- 엣지의 꺾임점은 저장하지 않는다. 노드를 옮기는 즉시 무효가 되기 때문이다. 화면에서는 직교 경로를 매번 계산하고, 다른 노드를 지나가면 연결 면과 꺾는 위치의 조합 중 가장 덜 가리는 길을 고른다. 근사 방식이라 빽빽한 그림에서는 노드 뒤로 지나가는 엣지가 남을 수 있다.

## 6. 상태 동기화와 충돌 방지

### 6.1 기본 규칙

1. **허브가 순서를 정한다.** 웹과 MCP의 tx는 같은 큐에서 하나씩 처리되고 `revision`이 1씩 증가한다.
2. **처리 순서는 검증 → 메모리 적용 → 파일 저장 → 브로드캐스트다.** 저장에 실패하면 `PERSIST_FAILED`로 거부하고 메모리를 되돌린다. 응답을 받은 변경은 디스크에 있다.
3. **웹은 낙관적으로 동작한다.** 화면은 `confirmed`에 `pending` tx를 차례로 적용한 결과다.
4. `applied`를 받으면 `confirmed`에 적용한다. 자기 `txId`면 `pending`에서 제거하고, 아니면 남은 `pending`을 새 `confirmed` 위에 다시 적용한다.
5. `revision`이 연속되지 않으면 `hello`를 다시 보내 전체 문서를 받는다.
6. 허브는 최근 tx 1,000개를 기억한다. 응답 전에 연결이 끊겨 다시 보낸 tx는 다시 적용하지 않고 처음의 결과를 돌려준다. 이 기록은 메모리에만 있으므로, 저장과 응답 사이에 허브가 종료되면 재전송한 추가·삭제는 거부로 표시될 수 있다. 데이터는 중복되거나 사라지지 않는다.

### 6.2 웹 수정과 MCP 수정이 부딪힐 때

| 상황 | 결과 |
|---|---|
| 같은 노드의 **다른 필드** 수정 | 둘 다 반영된다. patch에는 바뀐 필드만 들어간다 |
| **같은 필드** 수정 | 허브에 나중에 도착한 쪽이 남는다 |
| 한쪽이 삭제, 다른 쪽이 수정 | 삭제가 우선한다. 수정은 `NOT_FOUND`로 거부되고 웹은 알림을 표시한다 |
| 사용자가 드래그 중인 노드를 MCP가 이동 | 드래그 중에는 사용자의 임시 좌표를 표시한다. 놓은 위치가 최종값이 된다 |
| 사용자가 라벨 입력 중에 MCP가 라벨 수정 | 입력창은 바뀌지 않는다. 확정하면 사용자 값이, 취소하면 MCP 값이 남는다 |
| 사용자가 그룹을 옮긴 뒤 이전 부모 기준의 정렬 결과가 도착 | 부모가 달라진 항목은 건너뛴다 |
| 정렬 계산 중 그래프 구조가 변경됨 | 노드, 엣지, 부모, 접힘이 바뀌었으면 다시 계산한다(최대 3회). 이후에는 유효한 항목만 적용한다 |
| 순환 포함 관계가 되는 동시 이동 | 나중 tx가 `CYCLE`로 거부된다 |

Claude가 오래된 상태를 보고 덮어쓰는 일을 막고 싶을 때를 위해, MCP 쓰기 도구는 선택 인자 `expectedRevision`을 받는다. 값이 다르면 `REVISION_CONFLICT`와 현재 리비전을 돌려준다.

### 6.3 Undo/Redo

- 웹의 히스토리에는 **자기 변경만** 쌓인다. Ctrl+Z가 Claude의 작업을 예고 없이 취소하지 않게 하기 위해서다.
- MCP 변경은 "Claude: 노드 12개 추가"와 되돌리기 버튼이 있는 알림으로 표시하고, `inverse`를 새 tx로 보내 되돌린다. 알림을 닫기 전에 이어진 변경은 하나로 모아 한 번에 되돌린다.
- Undo도 일반 tx다. 대상이 이미 삭제되어 거부되면 해당 항목을 버리고 알린다.

### 6.4 연결 끊김과 저장

- **파일:** 같은 폴더의 임시 파일에 쓴 뒤 `rename`으로 교체한다. 마지막 저장 이후 외부에서 수정된 흔적이 있으면 덮어쓰기 전에 그 파일을 `*.conflict-<시각>.json`으로 보존한다. 시작 시 파일이 손상되어 있으면 빈 문서로 대체하지 않고 오류를 내며 종료한다.
- **localStorage:** `confirmed`와 `pending`을 디바운스 저장한다. 허브와 연결된 적이 없으면 문서만 저장한다. 허브 없이도 웹 에디터는 열리고 편집된다.
- **재접속:** `welcome`의 문서를 `confirmed`로 삼고 `pending`을 다시 보낸다. ID를 클라이언트가 만들기 때문에 이미 반영된 추가와 삭제는 거부될 뿐 중복되지 않는다.
- **오프라인 변경 일부가 거부되면** 재접속 직전 문서를 백업으로 남기고 JSON 다운로드를 제공한다.
- **탭 전환:** 활성 탭이 바뀌면 허브가 모든 창에 `welcome`을 보낸다. 웹은 입력 중이던 내용을 보던 탭에 확정한 뒤 옮겨 간다. 실행 취소 목록은 창을 닫을 때까지 탭마다 따로 유지한다. 연결이 끊긴 동안에는 보던 탭만 편집할 수 있다.
- **끊긴 동안 활성 탭이 바뀌었으면** `pending`을 원래 탭으로 보내고 활성 탭을 연다. 단순화: 보낸 직후 답을 받기 전에 다시 끊기면 그 변경은 다시 보내지 않는다.
- **로컬 문서가 허브의 어느 탭에도 없으면** 허브 문서를 열지(로컬은 백업), 로컬 문서를 새 탭으로 열지 묻는다. 로컬에 잃을 변경이 없으면 허브 문서를 열고, 허브 문서가 한 번도 편집되지 않은 빈 문서면 로컬 문서를 올린다.
- **여러 탭:** Web Locks로 한 탭만 localStorage에 기록한다. 그 탭이 닫히면 다른 탭이 권한과 보내지 못한 변경을 넘겨받는다. 단순화: 나머지 탭도 연결이 끊긴 동안 편집할 수 있고, 저장되지 않은 채 닫으려 하면 브라우저가 경고한다. 경고를 무시하고 닫으면 그 변경은 사라진다.

## 7. MCP 도구

등록 명령: `claude mcp add --transport http graph-draw http://127.0.0.1:4517/mcp`

| 도구 | 입력 | 결과와 규칙 |
|---|---|---|
| `list_tabs` | 없음 | 활성 탭과 모든 문서의 `tabId`, 제목, 리비전, 열림 여부 |
| `create_tab` | `title?` | 빈 문서를 만들어 활성화하고 `tabId`를 돌려준다 |
| `goto_tab` | `tabId` | 활성 탭을 바꾼다. 닫힌 문서면 다시 연다 |
| `close_tab` | `tabId?` | 파일은 남긴다. 마지막 탭이면 빈 탭을 만들고, 이미 빈 탭이면 그대로 둔다. 결과는 `list_tabs`와 같다 |
| `import_python` | `path`, `title?` | 파이썬 폴더를 분석해 모두 접힌 지도를 새 탭에 만든다. 절대 경로만 받고, 노드 2,000개를 넘으면 거부한다 |
| `get_graph` | `includePositions?` | 리비전, 노드, 엣지. 기본은 좌표를 빼서 토큰을 아낀다 |
| `add_node` | `nodes: [{ id?, type, label, subtext?, tags?, category?, parentId?, position? }]` (1~200개) | 생성된 ID 목록. 좌표가 없으면 겹치지 않는 자리에 둔다 |
| `update_node` | `id`, 변경할 필드, `parentId?`, `position?` | 부모만 바꾸면 새 부모 안의 빈자리에 둔다 |
| `delete_node` | `id`, `children?: promote \| cascade` | 기본값은 자식을 보존하는 `promote` |
| `add_edge` | `edges: [{ id?, source, target, label?, ... }]` (1~200개) | 생성된 ID 목록 |
| `update_edge` | `id`, 변경할 필드 | 끝점 변경 포함 |
| `delete_edge` | `id` | |
| `toggle_group_collapse` | `id`, `collapsed?` | 값을 주면 그 상태로 설정하고, 없으면 반전. 재시도 안전성을 위해 명시를 권장 |
| `apply_auto_layout` | `groupId?`, `direction?` | 전체 또는 특정 그룹 내부만 정렬 |
| `export_workflow_json` | 없음 | 검증된 Workflow JSON 전문. 임의 경로에 쓰지 않는다 |

- `get_graph` 이하 모든 도구는 `tabId?`를 받는다. 생략하면 호출 시점의 활성 탭이다. 사용자가 도중에 탭을 바꿀 수 있으므로 `export_workflow_json`을 뺀 모든 응답에 `tabId`를 넣고, 이어지는 호출에 지정하도록 안내한다. 닫힌 탭은 거부한다.
- 도구의 읽기, 배치 계산, 적용은 허브의 tx 큐 안에서 한 번에 처리한다. 계산하는 동안 문서가 바뀌지 않으므로 허브에는 재계산이 필요 없다. 재계산은 큐 밖에서 계산하는 웹에만 적용된다.
- 알 수 없는 인자는 무시하지 않고 오류로 알린다.
- 모든 쓰기 도구는 `expectedRevision?`을 받고 새 `revision`을 돌려준다. 호출 하나가 tx 하나다.
- `add_node`와 `add_edge`는 배열을 받는다. 노드 50개를 추가할 때 호출이 50번에서 1번으로 줄고 화면도 한 번에 바뀐다.
- `id`로 `auth-service` 같은 이름을 직접 지정할 수 있어, 노드 ID 응답을 기다리지 않고 엣지를 작성할 수 있다.

## 8. UI 설계 기준

| 노드 | 모양 | 기본 크기 |
|---|---|---|
| Process | 사각형 | 200×72 |
| Decision | 마름모 | 180×120 |
| Database | 원통 | 180×96 |
| Service/API | 육각형 | 208×80 |
| Note | 모서리가 접힌 메모 | 200×96 |
| Group | 헤더가 있는 컨테이너. 접으면 겹친 카드와 요약 배지 | 360×240 |

- **구현:** SVG 외곽선과 HTML 텍스트를 겹친다. 모양별 차이는 외곽선과 텍스트 안전 영역뿐이므로 `NodeCard` 하나가 일반 노드 5종을 그린다.
- **넘치는 내용:** 텍스트나 태그가 노드의 `size`를 넘으면 말줄임(`…`)으로 표시한다. 태그는 들어가는 만큼만 보이고 나머지는 `+N`으로 표시한다. 노드를 클릭해 선택하면 전체 내용이 보이도록 확장되고, 선택을 해제하면 돌아온다.
  - 확장은 화면에만 적용되는 상태다. 문서의 `size`를 바꾸지 않으므로 동기화, Undo, 정렬에 영향이 없다.
  - 확장된 노드는 다른 노드 위에 떠서 표시되며 주변 노드를 밀지 않는다. 엣지는 원래 크기의 경계에 그대로 붙어 있다.
  - 마름모는 내용이 넘칠 때만 사각형으로 펼친다. 펼친 상태에서 크기를 조절하면 끄는 동안 실제 크기로 보인다.
  - 넘치지 않는 노드는 클릭해도 크기가 변하지 않는다. 여러 노드를 선택했을 때는 확장하지 않는다.
- **화면 구성:** 전체 캔버스 위에 하단 중앙 플로팅 툴바, 선택했을 때만 나타나는 우측 인스펙터. 선택한 항목을 가리게 되면 왼쪽에 연다. 왼쪽 사이드바에는 폴더의 모든 그래프를, 위쪽 탭 막대에는 열린 것만 표시한다. 허브와 연결된 적이 없으면 둘 다 나타나지 않는다.
- **타이포그래피:** JetBrains Mono. 라벨 13px/600, 서브텍스트 11px/400, 태그 10px/500.
- **테마:** 최초 실행 시 OS 설정을 따르고 이후 사용자의 선택을 `localStorage`에 저장한다.
- **연결 추적:** 켜진 동안 하나만 선택한 노드를 기준으로 연결된 노드와 엣지만 강조한다. 켜짐 여부와 단계는 화면 상태일 뿐이라 문서, 실행 취소, 허브에 들어가지 않는다. 강조 대상은 문서, 기준, 단계가 바뀔 때만 다시 계산한다. 상세 설계는 [호출 지도 설계](docs/superpowers/specs/2026-12-23-python-call-map-design.md)에 있다.
- **편집:** 더블클릭하면 제자리에서 편집한다. Enter 확정, Shift+Enter 줄바꿈, Esc 취소, Tab으로 라벨 → 서브텍스트 → 태그 이동. 한글 조합 중의 Enter는 확정으로 처리하지 않는다.
- **접근성:** 키보드로 선택, 이동, 접기가 가능하다. 색 외에 모양이나 아이콘으로도 구분된다. `prefers-reduced-motion`을 따른다.

## 9. 구현 로드맵

각 Phase는 검증 기준을 모두 통과하고 보고한 뒤 다음으로 넘어간다.

### Phase 1: 도메인 코어 (완료)

모노레포 구성, 스키마, 리듀서, `projectGraph`, ELK 변환. UI는 없다.

검증 (Vitest):

- [x] 임의의 유효한 Op 묶음에 대해 `applyTx` 후 `inverse`를 적용하면 원본과 완전히 같다
- [x] 중첩 3단계에서 임의 순서로 접고 펼쳐도 엣지와 자식의 `position`, `size`가 바뀌지 않는다
- [x] §4.2의 표와 투영 결과가 일치하고, 모든 투영 엣지의 끝점이 화면에 보이는 노드다
- [x] 순환, 중복 ID, 없는 부모/끝점을 거부하고 실패한 tx는 문서를 바꾸지 않는다
- [x] 노드 200개와 중첩 그룹을 정렬했을 때 형제끼리 겹치지 않고 자식이 부모 안에 있다
- [x] 펼친 그룹이 형제와 겹칠 때 겹침이 사라지고, 펼친 그룹의 좌상단과 모든 그룹의 내부 배치가 그대로다

### Phase 2: 웹 에디터 (오프라인, 완료)

React Flow v13 코드는 설치된 `@xyflow/react`의 `.d.ts`를 직접 확인하고 작성한다. v12 예제나 기억에 의존하지 않는다.

캔버스, 노드 6종, 인라인 편집, 그룹 넣기/빼기, 접기/펼치기, 정렬, Undo/Redo, 테마, JSON 열기/저장, localStorage.

검증 (Playwright와 직접 확인):

- [x] 6종을 만들고, 노드와 엣지의 라벨·서브텍스트·태그를 더블클릭으로 편집한다
- [x] 긴 텍스트와 많은 태그가 말줄임되고, 클릭하면 확장되며, 해제하면 돌아온다. 이때 문서의 `size`와 리비전은 바뀌지 않는다
- [x] 노드를 그룹에 넣고, 접고, 펼치고, 빼낸다. 놓는 순간 화면 위치가 튀지 않는다
- [x] 접힌 자리에 다른 노드를 둔 뒤 펼치면 겹치지 않고, 내부 배치가 유지되며, Undo 한 번으로 돌아온다
- [x] 새로고침 후 문서가 복원되고, 저장한 JSON을 다시 열면 내용이 같다
- [x] 라이트/다크 화면을 캡처해 확인하고 본문 텍스트 대비가 4.5:1 이상이다
- [x] 노드 300개에서 드래그가 끊김 없이 동작한다(프레임 시간 중앙값 20ms 이하)

### Phase 3: 허브와 실시간 동기화 (완료)

허브, 파일 저장, WebSocket, 낙관적 업데이트, 재접속, 충돌 처리. `pnpm dev` 하나로 허브와 웹을 함께 실행한다.

멀티탭 Web Locks와 충돌 사본 생성은 핵심 동기화 구현에 방해가 되면 단순화할 수 있다. 단순화하면 그 내용과 남는 위험을 이 문서에 기록한다.

검증 (실제 소켓을 사용하는 통합 테스트):

- [x] 클라이언트 2개가 임의 Op를 동시에 보내도 두 클라이언트, 허브, 파일의 최종 문서가 같다
- [x] §6.2 표의 각 행에 대응하는 테스트가 있다
- [x] 편집 중 허브를 강제 종료해도 응답받은 변경은 파일에 남고, 재시작하면 `pending`이 반영된다
- [x] 허용되지 않은 `Origin`과 `Host`, 잘못된 메시지를 거부하고 허브는 계속 동작한다
- [x] `pnpm dev` 한 번으로 허브와 웹이 뜨고, 종료하면 둘 다 내려간다
- [x] 외부에서 수정된 파일은 충돌 사본으로 보존된다(단순화 가능 항목)

### Phase 4: MCP 서버와 마감 (완료)

MCP 도구, MCP 변경 알림과 되돌리기, 허브의 빌드된 웹 제공, 빌드/실행 스크립트, README.

검증:

- [x] SDK 클라이언트로 모든 도구의 정상 경로와 오류 경로를 호출한다
- [x] 실제 Claude Code에서 노드 30개 이상과 중첩 그룹을 만들고 정렬하면 웹에 즉시 반영된다
- [x] 사용자가 웹에서 바꾼 내용이 다음 `get_graph`에 나타난다
- [x] 웹을 닫은 상태에서도 모든 도구가 동작하고, 다시 열면 결과가 보인다
- [x] 새 클론에서 README의 명령만으로 실행된다

### 초기 버전에서 제외

DB, 로그인, 원격 협업, 다른 사용자의 커서 표시, PNG/SVG 내보내기, 모바일 전용 UI, 엣지 꺾임점 수동 편집, 임의 색상 지정.

## 10. 확정된 결정

| # | 항목 | 결정 |
|---|---|---|
| Q1 | Claude Code 연결 | HTTP. `pnpm dev` 한 번으로 허브와 웹을 함께 실행 |
| Q2 | 엣지 도구 | `update_edge`, `delete_edge` 추가 (탭 도구 4개를 더해 총 14개. 이후 `import_python` 추가) |
| Q3 | 펼칠 때의 겹침 | 그룹 내부를 보존하고 형제를 오른쪽과 아래로만 밀어냄 |
| Q4 | React Flow | v13. 설치된 타입 정의를 확인하고 작성 |
| Q5 | 넘치는 텍스트와 태그 | 말줄임 후 클릭하면 확장(§8) |
