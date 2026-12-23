# 파이썬 호출 지도와 추적 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 파이썬 저장소를 접힌 호출 지도로 가져오고, 웹에서 노드를 누르면 들어오고 나가는 연결을 강조한다.

**Architecture:** 추적은 `shared-schema`의 순수 함수가 계산하고 웹이 결과를 표시한다. 가져오기는 허브가 `analyze.py`를 실행해 받은 JSON을 일반 `Workflow`로 바꿔 새 탭에 넣는다. 문서 스키마와 통신 규약은 바꾸지 않는다.

**Tech Stack:** TypeScript, React Flow 13, Zustand, elkjs, vitest, Playwright, 파이썬 표준 라이브러리 `ast`

**Spec:** [2026-12-23-python-call-map-design.md](../specs/2026-12-23-python-call-map-design.md)

## Global Constraints

- 새 의존성을 추가하지 않는다. 분석기는 파이썬 3.9 이상의 표준 라이브러리만 쓴다.
- 대상 코드는 읽기만 하고 import하거나 실행하지 않는다. 자식 프로세스는 셸 없이 실행한다.
- `schema.ts`, `ops.ts`, `protocol.ts`를 고치지 않는다.
- 추적 상태는 문서, 실행 취소 목록, 허브에 들어가지 않는다.
- 노드 상한 2,000개, 분석 제한 시간 60초, 추적 단계 기본값 2.
- 화면 문구와 주석은 한국어로 쓴다. 주석은 이유가 필요한 곳에만 둔다.
- 작업 전에 `python-call-map` 브랜치를 만든다. `main`에 직접 커밋하지 않는다.

## Review Focus

1. 매개변수나 지역 변수가 모듈 함수와 이름이 같을 때(`def run(load): load()`): 모듈 함수로 연결하지 않는다. → Task 3
2. 같은 이름을 두 번 정의한 코드(`if/else`, `@overload`, 프로퍼티 setter): 노드 하나로 합치고 ID 중복으로 실패하지 않는다. → Task 3
3. 한글과 공백이 든 폴더 경로: 그대로 분석된다. → Task 4
4. 추적 중에 기준 노드가 다른 곳에서 삭제될 때: 강조가 풀리고 오류가 없다. → Task 2
5. 접힌 그룹이 여러 겹인 함수로 이동할 때: 모두 펼쳐진 뒤 그 함수가 화면에 보인다. → Task 2

## 파일 구성

| 파일 | 역할 |
|---|---|
| `packages/shared-schema/src/trace.ts` (새 파일) | 연결 탐색 |
| `apps/web/src/canvas/lit.ts` (새 파일) | 탐색 결과를 화면에 보이는 노드·선 ID로 변환 |
| `apps/web/src/panels/TracePanel.tsx` (새 파일) | 단계 선택과 연결 목록 |
| `packages/mcp-server/src/analyze.py` (새 파일) | 파이썬 분석, JSON 출력 |
| `packages/mcp-server/src/python.ts` (새 파일) | 분석기 실행, `Workflow` 변환, 배치 |

---

### Task 1: 연결 탐색 함수

**Files:**
- Create: `packages/shared-schema/src/trace.ts`
- Modify: `packages/shared-schema/src/index.ts`
- Test: `packages/shared-schema/test/trace.test.ts`

**Interfaces:**
- Consumes: `Workflow`, `descendantsOf(nodes, id)`(`reduce.ts`. 반환값에 자신이 포함되는지 먼저 확인한다)
- Produces:

```ts
export type TraceDepth = 1 | 2 | "all";
export interface TracedNode { id: string; step: number; guessed: boolean }
export interface Trace {
  incoming: TracedNode[];
  outgoing: TracedNode[];
  /** 기준과 그 자손, 양쪽에서 닿은 노드 */
  nodes: ReadonlySet<string>;
  /** 지나간 선과 기준 그룹 내부의 선 */
  edges: ReadonlySet<string>;
}
export function traceGraph(doc: Pick<Workflow, "nodes" | "edges">, focusId: string, depth: TraceDepth): Trace;
```

- [ ] **Step 1: 실패하는 테스트 작성.** 기존 `helpers.ts`의 `leaf`, `group`, `edge`, `workflow`를 쓴다.

```ts
const names = (list: TracedNode[]) => list.map((n) => `${n.id}:${n.step}`);
const line = (source: string, target: string, extra: object) => ({ ...edge(source, target), ...extra });

test("방향마다 단계까지만 따라간다", () => {
  const doc = workflow(["a", "b", "c", "d", "e"].map((id) => leaf(id)), [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("d", "e")]);
  const one = traceGraph(doc, "c", 1);
  expect([names(one.incoming), names(one.outgoing)]).toEqual([["b:1"], ["d:1"]]);
  expect([...one.edges].sort()).toEqual(["b-c", "c-d"]);
  expect(names(traceGraph(doc, "c", 2).incoming)).toEqual(["b:1", "a:2"]);
  expect(names(traceGraph(doc, "a", "all").outgoing)).toEqual(["b:1", "c:2", "d:3", "e:4"]);
});

test("순환해도 한 번만 방문하고 기준은 목록에 넣지 않는다", () => {
  const doc = workflow([leaf("a"), leaf("b")], [edge("a", "b"), edge("b", "a"), edge("a", "a")]);
  const trace = traceGraph(doc, "a", "all");
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["b:1"], ["b:1"]]);
  expect(trace.edges.size).toBe(3);
});

test("그룹은 안의 노드를 모두 기준으로 삼는다", () => {
  const doc = workflow([group("g", null, true), leaf("in1", "g"), leaf("in2", "g"), leaf("x"), leaf("y")],
    [edge("in1", "in2"), edge("x", "in1"), edge("in2", "y"), edge("x", "g", "to-group")]);
  const trace = traceGraph(doc, "g", 1);
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["x:1"], ["y:1"]]);
  expect([...trace.nodes].sort()).toEqual(["g", "in1", "in2", "x", "y"]);
  expect(trace.edges.has("in1-in2")).toBe(true);
});

test("가장 짧은 경로마다 점선이 있을 때만 추정이다", () => {
  const dotted = { line: "dotted" };
  const doc = workflow(["a", "b", "c", "d"].map((id) => leaf(id)), [line("a", "b", dotted), edge("a", "c"), edge("b", "d")]);
  const guessed = (d: Workflow) => traceGraph(d, "a", "all").outgoing.filter((n) => n.guessed).map((n) => n.id);
  expect(guessed(doc)).toEqual(["b", "d"]);
  expect(guessed({ ...doc, edges: [...doc.edges, edge("c", "d")] })).toEqual(["b"]);
});

test("양쪽 화살표는 양방향, 화살표 없음은 source에서 target으로 본다", () => {
  const doc = workflow([leaf("a"), leaf("b"), leaf("c")], [line("a", "b", { arrow: "both" }), line("a", "c", { arrow: "none" })]);
  const trace = traceGraph(doc, "a", 1);
  expect([names(trace.incoming), names(trace.outgoing)]).toEqual([["b:1"], ["b:1", "c:1"]]);
});
```

- [ ] **Step 2: 실패 확인.** `pnpm --filter @graph-draw/shared-schema exec vitest run test/trace.test.ts` → `traceGraph`가 없어 실패
- [ ] **Step 3: `traceGraph` 구현.** 방향별로 단계 단위 너비 우선 탐색을 한다. 새 노드의 `guessed`는 직전 단계에서 오는 모든 선에 대해 `이전 노드가 추정이거나 선이 dotted`일 때만 참이다. 이미 방문한 노드로 가는 선도 `edges`에 넣는다. `incoming`과 `outgoing`은 발견 순서로 돌려준다. `index.ts`에서 내보낸다.
- [ ] **Step 4: 통과 확인.** 같은 명령과 `pnpm typecheck` → 모두 통과
- [ ] **Step 5: 커밋.** `git commit -m "연결 탐색 함수 추가"`

---

### Task 2: 웹 추적

**Files:**
- Create: `apps/web/src/canvas/lit.ts`, `apps/web/src/panels/TracePanel.tsx`
- Modify: `apps/web/src/store.ts`, `apps/web/src/canvas/{NodeCard,GroupCard,LinkEdge}.tsx`, `apps/web/src/canvas/navigate.ts`, `apps/web/src/panels/{Inspector,Toolbar}.tsx`, `apps/web/src/App.tsx`, `apps/web/src/theme.css`, `README.md`(조작 표)
- Test: `apps/web/test/lit.test.ts`, `apps/web/e2e/trace.spec.ts`

**Interfaces:**
- Consumes: Task 1의 `traceGraph`, `Trace`, `TraceDepth`. 기존 `soloId`, `setFlow`, `syncFlow`, `toggleGroup`
- Produces:

```ts
// lit.ts
export function litIds(nodes: readonly GraphNode[], edges: readonly ProjectedEdge[], trace: Trace): ReadonlySet<string>;
// store.ts의 State
tracing: boolean;            // 초기값 false
traceDepth: TraceDepth;      // 초기값 2
trace: Trace | null;         // tracing이고 soloId가 있을 때만
lit: ReadonlySet<string> | null;
export function setTracing(patch: Partial<Pick<State, "tracing" | "traceDepth">>): void;
// navigate.ts
export function goToNode(id: string): Promise<void>;
```

- [ ] **Step 1: `lit.test.ts` 작성**

```ts
// 바깥 그룹 outer(펼침) 안에 접힌 g가 있고 g 안에 a, 최상위에 b와 c
const doc = createWorkflow({
  nodes: [
    createNode({ id: "outer", type: "group" }), createNode({ id: "g", type: "group", parentId: "outer", collapsed: true }),
    createNode({ id: "a", type: "process", parentId: "g" }), createNode({ id: "a2", type: "process", parentId: "g" }),
    createNode({ id: "b", type: "process" }), createNode({ id: "c", type: "process" }),
  ],
  edges: [createEdge({ id: "e1", source: "a", target: "b" }), createEdge({ id: "e2", source: "a2", target: "b" }), createEdge({ id: "e3", source: "c", target: "a2" })],
});

test("접힌 그룹, 담고 있는 그룹, 묶인 선을 강조한다", () => {
  const { edges } = projectGraph(doc);
  const only = { ...doc, edges: doc.edges.filter((e) => e.id !== "e2") };
  const lit = litIds(doc.nodes, edges, traceGraph(only, "b", 1));
  expect([...lit].filter((id) => ["outer", "g", "b", "c"].includes(id)).sort()).toEqual(["b", "g", "outer"]);
  expect(lit.has("bundle:g:b")).toBe(true);
  expect(lit.has("e3")).toBe(false);
});
```

- [ ] **Step 2: 실패 확인.** `pnpm --filter @graph-draw/web exec vitest run --dir test lit` → 모듈이 없어 실패
- [ ] **Step 3: `litIds` 구현.** 추적된 노드와 그 조상 그룹 전부, 그리고 `members` 중 하나라도 `trace.edges`에 있는 `ProjectedEdge.id`를 담는다. 같은 명령으로 통과를 확인한다.
- [ ] **Step 4: `trace.spec.ts` 작성.** `helpers.ts`의 `open`, `card`, `saved`, `node`, `edge`를 쓰고, 흐린 상태는 카드 안의 `[data-dim]`으로 확인한다. 문서는 `main → mid → leaf`, 무관한 `other`, 두 겹으로 접힌 그룹 `outer > inner` 안의 `deep → mid`로 만든다. 노드 좌표는 서로 겹치지 않고 1280×800 화면에 들어오게 둔다. 테스트:
  - `"추적을 켜고 노드를 누르면 무관한 노드만 흐려진다"`: 버튼 `연결 추적 (T)`을 누르고 `mid`를 클릭한다. `other`는 흐리고 `main`, `leaf`, `outer`는 흐리지 않다. `other`를 클릭하면 기준이 바뀌어 `mid`가 흐려진다. Escape 뒤에는 `[data-dim]`이 0개다.
  - `"단계를 바꾸면 목록과 강조가 함께 바뀐다"`: `leaf` 기준 1단계에서는 목록에 `mid`만 있고, 2단계에서는 `main`과 `deep`도 나온다.
  - `"목록에서 여러 겹 접힌 함수로 이동한다"`: `mid` 기준 목록의 `deep`을 누르면 `card(page, "deep")`이 `toBeInViewport()`이고 선택되며, 저장된 문서에서 `outer`와 `inner`가 모두 펼쳐져 있다.
  - `"추적은 문서를 바꾸지 않는다"`: `T`로 켜고, 노드를 고르고, 단계를 바꾸고, `T`로 끈 뒤 `saved(page)`가 처음과 같다.
  - `"기준 노드를 지우면 강조가 풀린다"`: `mid`를 고르고 Delete를 누르면 `[data-dim]`이 0개이고 `open`이 돌려준 오류 목록이 비어 있다.
  - `"입력 중의 t는 단축키가 아니다"`: 라벨 입력창에 `t`를 입력해도 버튼의 `aria-pressed`가 `false`다.
- [ ] **Step 5: 상태 연결.** `trace`와 `lit`은 `setFlow`와 `setTracing`에서 갱신한다. `doc`, `soloId`, `tracing`, `traceDepth`가 직전 계산과 같으면 기존 객체를 그대로 둔다. 드래그 중에는 `setFlow`가 매 프레임 불리기 때문이다. `trace`가 `null`이면 `lit`도 `null`이다. 지워진 노드가 `soloId`로 남지 않는지 확인한다.
- [ ] **Step 6: 흐리게 표시.** 세 컴포넌트가 `useStore((s) => s.lit !== null && !s.lit.has(id))`를 구독하고, 참이면 `.card`, `.group-card`, 선의 `<g>`, `.link-label`에 `data-dim`을 붙인다. `theme.css`에서 `[data-dim]`은 `opacity: 0.2`, 키보드 포커스를 받은 노드와 선은 `opacity: 1`로 둔다.
- [ ] **Step 7: 조작 연결**
  - 도구 막대: 자동 정렬 앞에 `연결 추적 (T)` 버튼을 두고 `aria-pressed`로 상태를 나타낸다. 눌린 모습을 `.tool[aria-pressed="true"]`로 구분한다.
  - `App.tsx`: 조합 키 없는 `T`가 같은 동작을 한다. 한글 입력 상태에서도 동작하도록 `e.code === "KeyT"`로 판별한다.
  - 선택한 노드가 없을 때 켜면 `노드를 하나 선택하면 연결을 추적합니다.`를 알린다.
  - `TracePanel`: `trace`가 있을 때 속성 패널의 맨 위에 나온다. 단계 버튼은 `1`, `2`, `전체`이고, 제목은 `들어오는 연결 N`과 `나가는 연결 N`이다. 항목은 단계, 이름 순으로 정렬하고 이름, `N단계`, 추정이면 `추정`을 표시한다. 라벨이 비었으면 `이름 없음`이다.
  - `goToNode`: 접힌 조상을 바깥쪽부터 `toggleGroup`으로 펼친다. 하나라도 펼쳐지지 않았거나 그사이 노드가 사라졌으면 멈춘다. 끝나면 `syncFlow([id])`로 선택하고 화면 가운데로 옮긴다. 가운데 좌표 계산은 `reveal`에 있는 코드를 함께 쓴다.
- [ ] **Step 8: 통과 확인.** `pnpm typecheck`, `pnpm --filter @graph-draw/web test`, `pnpm test:e2e` → 기존 테스트까지 모두 통과. 밝은 테마와 어두운 테마에서 화면을 직접 보고, 흐린 노드의 글자가 강조된 노드와 분명히 구분되는지 확인한다.
- [ ] **Step 9: README의 조작 표에 연결 추적을 추가하고 커밋.** `git commit -m "연결 추적과 함수 이동 추가"`

---

### Task 3: 파이썬 분석기

**Files:**
- Create: `packages/mcp-server/src/analyze.py`
- Test: `packages/mcp-server/test/analyze.test.ts`

**Interfaces:**
- Produces: `python -I analyze.py <절대 경로>`가 표준 출력에 아래 JSON을 쓴다. 비ASCII 문자는 이스케이프한다. 경로 구분자는 항상 `/`다.

```ts
interface Analysis {
  /** 읽은 .py 파일 수 */
  files: number;
  skipped: { path: string; reason: string }[];
  /** id는 "경로::이름". 예: "pkg/a.py::Order.save", "pkg/a.py::<module>" */
  defs: { id: string; kind: "class" | "function" | "module"; path: string; line: number; /** 바깥 클래스의 id */ parent: string | null }[];
  calls: { source: string; target: string; guessed: boolean }[];
  /** 메서드 id마다, 그 메서드일 수도 있는 모호한 호출 위치의 수 */
  ambiguous: Record<string, number>;
}
```

- [ ] **Step 1: `python-dev-style` 스킬을 불러 파일 형식 규칙을 확인한다.** 이 계획과 충돌하면 이 계획의 파일 구성과 표준 라이브러리 제한을 따른다.
- [ ] **Step 2: 실패하는 테스트 작성.** 테스트마다 임시 폴더에 파일을 쓰고 `execFile`로 분석기를 실행하는 `run(files: Record<string, string>)`을 둔다. `edges(result)`는 `"출발 -> 도착"` 문자열 목록이고 추정이면 뒤에 `?`를 붙인다. 테스트와 기대값:

| 테스트 | 입력 | 기대 |
|---|---|---|
| 확정 | `a.py`: `from .b import save as s` / `from . import b` / `def run(): s(); b.load()`, 같은 폴더의 `b.py`에 두 함수, `__init__.py` | `run`에서 `save`, `load`로 확정 |
| 다시 내보낸 이름 | `pkg/__init__.py`: `from .core import go`, 다른 파일에서 `from pkg import go; go()` | `pkg/core.py::go`로 확정 |
| `src` 구조 | `src/app/a.py`에서 `from app.b import f` | `src/app/b.py::f`로 확정 |
| 메서드 | 다른 파일의 `Base.save`를 상속한 `Child.run`이 `self.save()`와 `super().close()` 호출 | `Base.save`, `Base.close`로 확정 |
| 외부 부모 | `class A(dict)`가 `super().__init__()` 호출, 저장소에 다른 `__init__` 존재 | 연결도 모호 표시도 없음 |
| 클래스 생성 | `__init__`이 있는 클래스와 없는 클래스를 생성 | 각각 `A.__init__`, 클래스 `B`로 확정 |
| 추정과 모호 | `x.only()`는 후보 1개, `x.many()`는 후보 2개 | `only`는 추정, `many`는 선 없이 두 후보의 `ambiguous`가 1 |
| 외부 | `import os; os.getcwd(); print()`, 저장소에 `getcwd` 메서드 존재 | 연결 없음 |
| 가려진 이름 | `def load(): ...`, `def run(load): load()`, `def run2(): load = 1; load()` | 연결 없음 |
| 중복 정의 | `if`/`else` 양쪽의 `def f`, `@property`와 setter | `defs`의 id가 중복되지 않음 |
| 최상위 호출 | 파일 최상위, 클래스 본문, 데코레이터, 기본 인수의 호출 | `<module>`에서 출발. 저장소 안의 대상으로 이어지는 호출이 없는 파일에는 `<module>`이 없음 |
| 중첩 함수 | `outer` 안의 `inner`가 `f()`를 호출하고 `outer`가 `inner()`를 호출 | `outer -> f` 하나만 있고 `inner`는 `defs`에 없음 |
| 합치기 | 같은 함수를 확정으로 두 번, 추정으로 한 번 호출 | 확정 선 하나 |
| 건너뛰기 | 문법 오류, 널 바이트, `.hidden/`, `node_modules/`, `pyvenv.cfg`가 있는 `myenv/` | 앞의 둘만 `skipped`에 있고 나머지는 언급되지 않음 |
| 실행하지 않음 | 최상위에서 `open("ran.txt", "w")`를 호출하는 파일 | 분석 뒤 `ran.txt`가 없음 |

- [ ] **Step 3: 실패 확인.** `pnpm --filter @graph-draw/mcp-server exec vitest run test/analyze.test.ts` → 파일이 없어 실패
- [ ] **Step 4: `analyze.py` 구현.** 두 번 훑는다. 먼저 모든 파일의 정의와 import를 모으고, 그다음 호출을 해석한다.
  - 해석 순서: 함수의 매개변수와 지역 대입 이름(있으면 외부로 처리) → 파일의 정의 → import한 이름 → 이름만 일치하는 메서드 후보
  - import한 모듈이나 이름에서 시작하는데 저장소에서 찾지 못한 호출은 외부다. 후보를 찾지 않는다.
  - `super().m()`은 부모 클래스에서만 찾고, 없으면 외부다.
  - import와 상속이 순환해도 끝나도록 방문한 항목을 기억한다.
  - 후보는 클래스에 직접 정의된 메서드만 센다. `ambiguous`는 호출 위치마다 1씩 더한다.
  - 파일은 바이트로 읽어 `ast.parse`에 넘긴다. `SyntaxError`, `ValueError`, `RecursionError`, `OSError`가 난 파일은 `skipped`에 넣는다. 파이썬 경고는 끈다.
  - 결과가 실행마다 같도록 폴더와 파일을 이름순으로 훑는다.
- [ ] **Step 5: 통과 확인.** 같은 명령 → 모두 통과
- [ ] **Step 6: 커밋.** `git commit -m "파이썬 호출 분석기 추가"`

---

### Task 4: 지도 변환과 `import_python`

**Files:**
- Create: `packages/mcp-server/src/python.ts`
- Modify: `packages/mcp-server/src/mcp.ts`, `README.md`, `ARCHITECTURE.md`(§2.1, §7, §8)
- Test: `packages/mcp-server/test/python.test.ts`, `packages/mcp-server/test/mcp.test.ts`

**Interfaces:**
- Consumes: Task 3의 `Analysis`, 기존 `layoutGraph(elk, doc, { groupId? })`, `applyTx`, `Refusal`, `workspace.create(doc)`
- Produces:

```ts
export const MAX_MAP_NODES = 2_000;
export function analyze(root: string): Promise<Analysis>;
export function buildMap(elk: Layouter, analysis: Analysis, options: { root: string; title: string }): Promise<Workflow>;
```

- [ ] **Step 1: `python.test.ts` 작성.** `buildMap`에는 손으로 만든 `Analysis`를 넣는다. 테스트와 기대값:
  - `"폴더, 파일, 클래스를 접힌 그룹으로 만든다"`: `pkg/a.py`의 클래스 `Order`와 메서드 `save`, 함수 `run`, `<module>`. 그룹은 `pkg`, `a.py`, `Order`이고 모두 접혀 있다. `save`의 라벨은 `save`, 설명은 `pkg/a.py:12`다. 메서드가 없는 클래스는 `process`다.
  - `"확정은 실선, 추정은 점선, 모호한 호출은 태그로 나타낸다"`: `line`이 `solid`와 `dotted`이고, 태그가 `모호한 호출 3`이다.
  - `"자신을 담은 그룹으로 가는 호출은 그리지 않는다"`: `Order.copy → Order`는 선이 없다.
  - `"긴 이름과 한글 이름도 고유한 ID가 된다"`: 100자가 넘고 끝만 다른 두 이름과 한글 함수 이름이 `Workflow.parse`를 통과한다.
  - `"모든 그룹을 펼쳐도 형제가 겹치지 않는다"`: 파일 6개, 파일마다 클래스 2개와 메서드 5개. 바깥쪽부터 `expandGroup`을 적용하고 `projectGraph` 결과에서 형제끼리 겹침을 검사한다.
  - `"내용 없는 파일은 그리지 않는다"`: 정의가 없는 `__init__.py`는 `defs`에 없으므로 노드가 없다. `note` 노드의 설명에 읽은 파일 수가 나온다.
  - `"상한을 넘으면 하위 폴더를 안내한다"`: 노드 2,001개 → `Refusal`의 코드가 `LIMIT_EXCEEDED`이고, 메시지에 노드가 많은 하위 폴더가 많은 순으로 최대 5개 있다.
  - `"한글과 공백이 든 폴더를 분석한다"`: 임시 폴더 `한글 폴더/`에 대한 `analyze`가 함수 1개를 돌려준다.
- [ ] **Step 2: `mcp.test.ts` 수정.** 도구 목록 테스트를 15개로 고치고 `import_python`을 넣는다. 추가 테스트:
  - `"파이썬 폴더를 새 탭에 그린다"`: 응답이 `{ tabId, files, nodes, calls, guessed, ambiguous, skipped }`이고, `tabId`가 활성 탭이며 `problems()`가 비어 있다. 제목의 기본값은 폴더 이름이다.
  - `"그릴 수 없으면 탭을 만들지 않는다"`: 상대 경로 `./src`, 없는 폴더, 파일 경로, `.py`가 없는 폴더를 각각 거부하고 탭 개수가 그대로다.
- [ ] **Step 3: 실패 확인.** `pnpm --filter @graph-draw/mcp-server test` → 새 테스트만 실패
- [ ] **Step 4: `analyze` 구현.** `python`, `python3`, `py`를 차례로 `-I -c "import sys; sys.exit(sys.version_info < (3, 9))"`로 확인해 처음 성공한 것을 쓴다. 윈도우의 스토어 연결용 `python.exe`도 여기서 걸러진다. `execFile`에 `timeout: 60_000`, `maxBuffer: 64 * 1024 * 1024`, `windowsHide: true`를 주고, 출력은 zod로 검증한다. 오류 문구:
  - 파이썬 없음: `파이썬 3.9 이상을 찾지 못했습니다. 설치한 뒤 허브를 다시 시작하세요.`
  - 시간 초과: `60초 안에 분석하지 못했습니다. 더 작은 하위 폴더를 지정하세요.`
- [ ] **Step 5: `buildMap` 구현**
  - ID는 이름에서 허용되지 않는 문자를 `-`로 바꾼 앞 55자에 `-`와 전체 id의 SHA-256 앞 8자를 붙인다.
  - 노드 수는 노드를 만든 직후, 배치하기 전에 확인한다. 선이 `MAX_EDGES`를 넘을 때도 같은 오류로 거부한다.
  - 배치는 가장 깊은 그룹부터 `layoutGraph(elk, doc, { groupId })`, 마지막에 전체 `layoutGraph(elk, doc)` 순서다. 매번 `applyTx`로 다음 문서를 얻는다.
  - `note` 라벨은 `분석 정보`다. 설명에는 대상 폴더, 분석 시각, 파일 수, `점선은 이름만 일치하는 추정 호출입니다. 재정의한 메서드, 콜백, 동적 호출은 빠질 수 있습니다.`를 넣는다.
- [ ] **Step 6: 도구 등록.** 입력은 `{ path: string, title?: Workflow.shape.title }`이고 `annotations`는 기존 `write`다. 경로를 먼저 검사하고, 완성된 문서만 `workspace.create()`에 넘긴다. `skipped`는 앞의 20개만 싣고 전체 개수를 `skippedCount`로 준다. `INSTRUCTIONS`에 `파이썬 저장소의 호출 구조는 노드를 직접 만들지 말고 import_python에 폴더의 절대 경로를 넘긴다.`를 추가한다.
- [ ] **Step 7: 통과 확인.** `pnpm typecheck`와 `pnpm test` → 모두 통과
- [ ] **Step 8: 문서 갱신.** README 도구 표와 실행 조건(가져오기에만 파이썬 3.9 이상 필요), ARCHITECTURE의 폴더 구조, 도구 표, 추적 상태 규칙
- [ ] **Step 9: 커밋.** `git commit -m "파이썬 호출 지도 가져오기 추가"`

---

### Task 5: 실제 저장소로 확인

**Files:** 문제가 나온 파일만 수정한다.

- [ ] **Step 1:** 임시 `--dir`과 빈 포트로 허브를 띄우고, 파이썬 표준 라이브러리의 `asyncio`와 `email` 폴더를 `import_python`으로 가져온다. 사용자의 `.graph-draw/`는 건드리지 않는다.
- [ ] **Step 2:** 브라우저에서 첫 화면이 접힌 지도인지, 그룹을 두 단계 펼쳐도 읽을 수 있는지, 함수 하나를 추적해 목록으로 이동할 수 있는지 확인하고 화면을 남긴다.
- [ ] **Step 3:** 확정 선 10개와 추정 선 10개를 골라 원본 코드와 대조한다. 확정이 하나라도 틀리면 원인을 재현하는 테스트를 Task 3의 파일에 추가하고 고친다. 추정이 틀린 비율은 결과 보고에 적는다.
- [ ] **Step 4:** 접힌 그룹이 많은 `asyncio` 지도에서 추적 기준을 바꿀 때 멈칫하지 않는지 확인한다.
- [ ] **Step 5:** `pnpm typecheck`, `pnpm test`, `pnpm test:e2e`를 마지막으로 실행한다. 고친 것이 있으면 커밋한다.
