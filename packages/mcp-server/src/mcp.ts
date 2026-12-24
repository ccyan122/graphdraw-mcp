import {
  Category, createEdge, createNode, createWorkflow, expandGroup, GraphEdge, GroupNode, Id, layoutGraph, LeafType, Point, Size, Workflow,
  type GraphNode, type Layouter, type Op,
} from "@graph-draw/shared-schema";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import ElkModule from "elkjs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { z } from "zod";
import { arrange } from "./arrange.ts";
import { Refusal, type Edit } from "./hub.ts";
import { analyze, buildMap } from "./python.ts";
import type { Workspace } from "./workspace.ts";

// CommonJS 패키지라 default의 타입이 모듈 해석 방식마다 다르게 보인다. Node에서는 항상 이 모양이다
const elk: Layouter = new (ElkModule as unknown as { default: new () => Layouter }).default();

const INSTRUCTIONS = `사용자가 웹 에디터에서 함께 보고 있는 아키텍처/워크플로우 다이어그램을 편집한다. 다이어그램마다 탭이 하나씩 있고, 활성 탭의 변경은 즉시 화면에 나타난다.
- 시작할 때 get_graph로 현재 내용을 확인한다. 사용자가 그사이 고쳤을 수 있으니 이어서 작업할 때도 다시 확인한다.
- tabId를 생략하면 사용자가 지금 보는 활성 탭에 적용된다. 사용자가 작업 도중 탭을 바꿀 수 있으니, 이어지는 호출에는 첫 응답의 tabId를 지정한다.
- 별개의 그림은 create_tab으로 새 탭에 그린다. create_tab, goto_tab, close_tab은 사용자의 화면도 바꾼다.
- 노드에는 auth-service처럼 의미 있는 id를 직접 지정한다. 그러면 응답을 기다리지 않고 엣지를 작성할 수 있다.
- 여러 개는 add_node, add_edge 한 번에 담는다. 소속 그룹도 같은 호출에서 함께 만들 수 있다.
- 좌표는 지정하지 말고, 구조를 다 만든 뒤 apply_auto_layout을 한 번 호출한다. 사용자가 직접 배치한 그림에 일부만 더할 때는 전체 정렬 대신 해당 그룹만 정렬한다.
- 라벨은 짧게 쓰고 자세한 내용은 subtext에 쓴다. 흐름의 분기는 decision과 엣지 라벨로 표현한다.
- 파이썬 저장소의 호출 구조는 노드를 직접 만들지 말고 import_python에 폴더의 절대 경로를 넘긴다.`;

const tab = { tabId: Id.optional().describe("대상 탭. 생략하면 현재 활성 탭") };
const common = { ...tab, expectedRevision: z.number().int().nonnegative().optional().describe("지정하면 문서가 이 리비전일 때만 적용한다") };
const { label, subtext, tags } = GroupNode.shape;
const text = {
  label: label.describe("짧은 이름"),
  subtext: subtext.describe("보조 설명. 기술 이름이나 역할"),
  tags: tags.describe("짧은 태그 목록"),
};
const category = Category.describe("색과 아이콘을 정하는 의미 분류");
const nodeText = { subtext: text.subtext.optional(), tags: text.tags.optional(), category: category.optional() };
const parentId = Id.nullable().optional().describe("소속 그룹의 id. null이면 최상위");
const position = Point.optional().describe("부모 그룹의 좌상단(최상위면 캔버스) 기준 좌표. 보통 생략한다");
const edgeStyle = GraphEdge.pick({ subtext: true, tags: true, sourceSide: true, targetSide: true, line: true, arrow: true }).partial().shape;

const NewNode = z.strictObject({
  id: Id.optional().describe("영문, 숫자, -, _로 된 고유한 이름. 생략하면 자동 생성"),
  type: z.enum([...LeafType.options, "group"]).describe("process 처리, decision 분기, database 저장소, service 서비스/API, note 메모, group 다른 노드를 담는 영역"),
  label: text.label, ...nodeText, parentId, position, size: Size.optional(),
});
const NewEdge = z.strictObject({ id: Id.optional(), source: Id, target: Id, label: text.label.optional(), ...edgeStyle });

/** 상태를 갖지 않는 방식이라 요청마다 새 서버를 만든다. 문서는 workspace가 갖고 있다 */
export async function handleMcp(request: IncomingMessage, response: ServerResponse, workspace: Workspace): Promise<void> {
  if (request.method !== "POST") return void response.writeHead(405, { Allow: "POST" }).end();
  const server = createMcpServer(workspace);
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  response.on("close", () => void server.close());
  await server.connect(transport as Parameters<typeof server.connect>[0]);
  await transport.handleRequest(request, response);
}

export function createMcpServer(workspace: Workspace): McpServer {
  const server = new McpServer({ name: "graph-draw", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  const read = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const destroy = { ...write, destructiveHint: true };

  const edit = (name: string, { tabId, expectedRevision }: { tabId?: string | undefined; expectedRevision?: number | undefined }, build: Edit["build"], extra: object = {}) =>
    reply(async () => {
      const hub = workspace.openedHub(tabId);
      const doc = await hub.edit({ label: name, build, expectedRevision, origin: { kind: "mcp", clientId: "mcp" } });
      return { tabId: hub.tabId, revision: doc.revision, ...extra };
    });

  const listTabs = () => {
    const { active, items } = workspace.tabs;
    return {
      activeTabId: active,
      tabs: items.map(({ tabId, title, opened }) => ({ tabId, title, opened, revision: workspace.hub(tabId).doc.revision })),
    };
  };

  server.registerTool("list_tabs", {
    description: "활성 탭과 모든 다이어그램의 목록을 읽는다. opened가 false면 닫힌 문서이며 goto_tab으로 다시 열 수 있다.",
    inputSchema: z.strictObject({}),
    annotations: read,
  }, () => reply(async () => listTabs()));

  server.registerTool("create_tab", {
    description: "빈 다이어그램을 새 탭으로 만들고 활성 탭으로 바꾼다.",
    inputSchema: z.strictObject({ title: Workflow.shape.title.optional().describe("다이어그램 제목") }),
    annotations: write,
  }, (input) => reply(async () => ({ tabId: await workspace.create(createWorkflow(defined(input))) })));

  server.registerTool("import_python", {
    description: "파이썬 폴더의 파일, 클래스, 함수와 호출 관계를 분석해 모두 접힌 지도를 새 탭에 그린다. 코드는 실행하지 않는다. 응답의 calls는 확정, guessed는 이름만 일치하는 추정(점선) 연결의 수, ambiguous는 어느 것인지 알 수 없는 호출이 있는 메서드의 수다. 큰 저장소는 하위 폴더를 지정한다.",
    inputSchema: z.strictObject({
      path: z.string().min(1).describe("분석할 폴더의 절대 경로"),
      title: Workflow.shape.title.optional().describe("다이어그램 제목. 생략하면 폴더 이름"),
    }),
    annotations: write,
  }, ({ path, title }) => reply(async () => {
    const analysis = await analyze(path);
    const doc = await buildMap(elk, analysis, { root: path, title: title ?? (basename(path) || path).slice(0, 200) });
    const guessed = doc.edges.filter((e) => e.line === "dotted").length;
    return {
      tabId: await workspace.create(doc),
      files: analysis.files, nodes: doc.nodes.length, calls: doc.edges.length - guessed, guessed, ambiguous: Object.keys(analysis.ambiguous).length,
      skipped: analysis.skipped.slice(0, 20), skippedCount: analysis.skipped.length,
    };
  }));

  server.registerTool("goto_tab", {
    description: "활성 탭을 바꾼다. 닫힌 문서면 다시 연다. 사용자의 화면도 그 탭으로 바뀐다.",
    inputSchema: z.strictObject({ tabId: Id }),
    annotations: { ...write, idempotentHint: true },
  }, ({ tabId }) => reply(async () => ({ tabId: await workspace.goto(tabId) })));

  server.registerTool("close_tab", {
    description: "탭을 닫는다. 문서 파일은 지우지 않으므로 goto_tab으로 다시 열 수 있다. 마지막 탭을 닫으면 빈 탭이 생기고, 이미 빈 탭이면 닫히지 않는다.",
    inputSchema: z.strictObject(tab),
    annotations: write,
  }, ({ tabId }) => reply(async () => {
    await workspace.close(tabId);
    return listTabs();
  }));

  server.registerTool("get_graph", {
    description: "현재 다이어그램의 노드와 엣지를 읽는다. 기본값인 항목은 생략되어 있다.",
    inputSchema: z.strictObject({ includePositions: z.boolean().optional().describe("좌표와 크기를 포함한다. 위치를 다룰 때만 쓴다"), ...tab }),
    annotations: read,
  }, ({ includePositions, tabId }) => reply(async () => {
    const hub = workspace.openedHub(tabId);
    return { tabId: hub.tabId, ...summarize(hub.doc, includePositions ?? false) };
  }));

  server.registerTool("export_workflow_json", {
    description: "다이어그램 전체를 저장 파일과 같은 JSON으로 내보낸다. 내용을 이해하는 용도로는 더 짧은 get_graph를 쓴다.",
    inputSchema: z.strictObject(tab),
    annotations: read,
  }, ({ tabId }) => reply(async () => Workflow.parse(workspace.openedHub(tabId).doc)));

  server.registerTool("add_node", {
    description: "노드와 그룹을 한 번에 추가한다. 같은 호출에서 만드는 그룹도 parentId로 쓸 수 있다. 좌표를 생략하면 겹치지 않는 자리에 놓인다.",
    inputSchema: z.strictObject({ nodes: z.array(NewNode).min(1).max(200), ...common }),
    annotations: write,
  }, ({ nodes: inputs, ...target }) => {
    const nodes = inputs.map(({ position, ...input }) => createNode({ ...defined(input), type: input.type, ...(position && { position }) }));
    const loose = new Set(nodes.filter((_, i) => !inputs[i]!.position).map((n) => n.id));
    return edit(`노드 ${nodes.length}개 추가`, target, (doc) =>
      arrange(doc, parentsFirst(nodes).map((node) => ({ op: "node.add", node })), loose, nodes.map((n) => n.id)),
    { ids: nodes.map((n) => n.id) });
  });

  server.registerTool("update_node", {
    description: "노드 하나를 고친다. 지정한 항목만 바뀐다. parentId만 바꾸면 새 그룹 안의 빈자리로 옮긴다.",
    inputSchema: z.strictObject({
      id: Id, type: LeafType.optional().describe("그룹은 바꿀 수 없다"), label: text.label.optional(), ...nodeText, parentId, position, size: Size.optional(), ...common,
    }),
    annotations: { ...write, idempotentHint: true },
  }, ({ id, parentId, position, tabId, expectedRevision, ...patch }) => edit("노드 수정", { tabId, expectedRevision }, (doc) => {
    const node = findNode(doc, id);
    const parent = parentId === undefined ? node.parentId : parentId;
    const moves = parent !== node.parentId || position !== undefined;
    const ops: Op[] = [];
    if (Object.keys(defined(patch)).length > 0) ops.push({ op: "node.update", id, patch: defined(patch) });
    if (moves) ops.push({ op: "node.place", id, parentId: parent, position: position ?? node.position });
    if (!moves && !patch.size) return ops;
    return arrange(doc, ops, new Set(moves && !position ? [id] : []), [id]);
  }));

  server.registerTool("delete_node", {
    description: "노드와 연결된 엣지를 삭제한다. 그룹을 삭제하면 안의 노드는 기본적으로 남는다.",
    inputSchema: z.strictObject({
      id: Id, children: z.enum(["promote", "cascade"]).optional().describe("promote(기본): 자식을 한 단계 위로 옮긴다. cascade: 자식까지 삭제한다"), ...common,
    }),
    annotations: destroy,
  }, ({ id, children = "promote", ...target }) => edit("노드 삭제", target, () => [{ op: "node.delete", id, children }]));

  server.registerTool("add_edge", {
    description: "노드 사이의 연결을 한 번에 추가한다. 노드가 먼저 있어야 한다.",
    inputSchema: z.strictObject({ edges: z.array(NewEdge).min(1).max(200), ...common }),
    annotations: write,
  }, ({ edges: inputs, ...target }) => {
    const edges = inputs.map((input) => createEdge({ ...defined(input), source: input.source, target: input.target }));
    return edit(`연결 ${edges.length}개 추가`, target, () => edges.map((edge) => ({ op: "edge.add", edge })), { ids: edges.map((e) => e.id) });
  });

  server.registerTool("update_edge", {
    description: "엣지 하나를 고친다. 지정한 항목만 바뀌며, source와 target으로 끝점을 옮길 수 있다.",
    inputSchema: z.strictObject({ id: Id, source: Id.optional(), target: Id.optional(), label: text.label.optional(), ...edgeStyle, ...common }),
    annotations: { ...write, idempotentHint: true },
  }, ({ id, tabId, expectedRevision, ...input }) => {
    const patch = defined(input);
    return edit("연결 수정", { tabId, expectedRevision }, (doc) => {
      if (!doc.edges.some((e) => e.id === id)) throw new Refusal("NOT_FOUND", `존재하지 않음: ${id}`);
      return Object.keys(patch).length > 0 ? [{ op: "edge.update", id, patch }] : [];
    });
  });

  server.registerTool("delete_edge", {
    description: "엣지 하나를 삭제한다.",
    inputSchema: z.strictObject({ id: Id, ...common }),
    annotations: destroy,
  }, ({ id, ...target }) => edit("연결 삭제", target, () => [{ op: "edge.delete", id }]));

  server.registerTool("toggle_group_collapse", {
    description: "그룹을 접거나 펼친다. 접어도 안의 노드와 엣지는 그대로 남고, 펼치면 겹치는 이웃을 밀어낸다.",
    inputSchema: z.strictObject({ id: Id, collapsed: z.boolean().optional().describe("원하는 상태. 생략하면 반대로 바꾼다"), ...common }),
    annotations: write,
  }, ({ id, collapsed, ...target }) => edit("그룹 접기/펼치기", target, (doc) => {
    const group = findGroup(doc, id);
    const next = collapsed ?? !group.collapsed;
    if (next === group.collapsed) return [];
    return next ? [{ op: "node.update", id, patch: { collapsed: true } }] : expandGroup(doc, id);
  }));

  server.registerTool("apply_auto_layout", {
    description: "노드를 흐름에 따라 자동으로 배치한다. groupId를 주면 그 그룹의 안쪽만 정렬한다. 전체 정렬은 사용자가 직접 놓은 위치도 바꾼다.",
    inputSchema: z.strictObject({ groupId: Id.optional(), direction: Workflow.shape.direction.optional().describe("흐름의 방향"), ...common }),
    annotations: { ...write, idempotentHint: true },
  }, ({ groupId, direction, ...target }) => edit("자동 정렬", target, async (doc) => {
    if (groupId !== undefined) findGroup(doc, groupId);
    const ops = await layoutGraph(elk, doc, defined({ groupId, direction }));
    if (groupId === undefined && direction && direction !== doc.direction) ops.push({ op: "doc.update", patch: { direction } });
    return ops;
  }));

  return server;
}

async function reply(run: () => Promise<object>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { isError: true, content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }] };
  }
}

function summarize(doc: Workflow, withPositions: boolean) {
  const { title, direction, revision } = doc;
  return {
    revision, title, direction,
    nodes: doc.nodes.map(({ position, size, ...node }) => ({ ...compact(node, NODE_DEFAULTS), ...(withPositions && { position, size }) })),
    edges: doc.edges.map((edge) => compact(edge, EDGE_DEFAULTS)),
  };
}

const EDGE_DEFAULTS = { label: "", subtext: "", sourceSide: null, targetSide: null, line: "solid", arrow: "end" };
const NODE_DEFAULTS = { subtext: "", category: "neutral", parentId: null, collapsed: false };

const compact = (item: object, defaults: Record<string, unknown>) => Object.fromEntries(
  Object.entries(item).filter(([key, value]) => !(key in defaults && defaults[key] === value) && !(Array.isArray(value) && value.length === 0)),
);

type Defined<T> = { [K in keyof T]?: Exclude<T[K], undefined> };
const defined = <T extends object>(input: T) => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Defined<T>;

/** 같은 호출에서 만드는 그룹을 자식보다 먼저 넣는다. 순환하면 남은 것을 그대로 붙여 리듀서가 거부하게 한다 */
function parentsFirst(nodes: GraphNode[]): GraphNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const sorted = new Set<GraphNode>();
  const visit = (node: GraphNode, path: Set<GraphNode>) => {
    const parent = node.parentId === null ? undefined : byId.get(node.parentId);
    if (parent && !sorted.has(parent) && !path.has(parent)) visit(parent, path.add(parent));
    sorted.add(node);
  };
  for (const node of nodes) visit(node, new Set([node]));
  // 같은 id가 두 번 들어오면 Set으로 걸러지지 않아 DUPLICATE_ID로 거부된다
  return [...sorted];
}

function findNode(doc: Workflow, id: string): GraphNode {
  const node = doc.nodes.find((n) => n.id === id);
  if (!node) throw new Refusal("NOT_FOUND", `존재하지 않음: ${id}`);
  return node;
}

function findGroup(doc: Workflow, id: string) {
  const node = findNode(doc, id);
  if (node.type !== "group") throw new Refusal("TYPE_MISMATCH", `그룹이 아님: ${id}`);
  return node;
}
