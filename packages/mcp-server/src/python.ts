import {
  applyTx, createEdge, createNode, createWorkflow, layoutGraph, MAX_EDGES,
  type GraphNode, type Layouter, type Workflow,
} from "@graph-draw/shared-schema";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { Refusal } from "./hub.ts";

export const MAX_MAP_NODES = 2_000;
const TIMEOUT = 60_000;
const SCRIPT = fileURLToPath(new URL("./analyze.py", import.meta.url));
const run = promisify(execFile);

/** analyze.py의 출력. id는 "경로::이름"이다 */
const Analysis = z.object({
  files: z.number(),
  skipped: z.array(z.object({ path: z.string(), reason: z.string() })),
  defs: z.array(z.object({ id: z.string(), kind: z.enum(["class", "function", "module"]), path: z.string(), line: z.number(), parent: z.string().nullable() })),
  calls: z.array(z.object({ source: z.string(), target: z.string(), guessed: z.boolean() })),
  /** 메서드마다, 그 메서드일 수도 있는 호출 위치의 수 */
  ambiguous: z.record(z.string(), z.number()),
});
export type Analysis = z.infer<typeof Analysis>;

/** 폴더의 파이썬 코드를 읽는다. 코드를 실행하지는 않는다 */
export async function analyze(root: string): Promise<Analysis> {
  if (!isAbsolute(root)) throw new Refusal("INVALID_MESSAGE", `절대 경로를 지정하세요: ${root}`);
  if (!(await stat(root).then((s) => s.isDirectory(), () => false))) throw new Refusal("NOT_FOUND", `폴더가 없습니다: ${root}`);
  const python = await findPython();
  try {
    const { stdout } = await run(python, ["-I", SCRIPT, root], { timeout: TIMEOUT, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    return Analysis.parse(JSON.parse(stdout));
  } catch (error) {
    if ((error as { killed?: boolean }).killed) throw new Refusal("LIMIT_EXCEEDED", "60초 안에 분석하지 못했습니다. 더 작은 하위 폴더를 지정하세요.");
    throw error;
  }
}

/** 윈도우의 python.exe는 스토어를 여는 가짜일 수 있어 직접 실행해 확인한다 */
async function findPython(): Promise<string> {
  for (const command of ["python", "python3", "py"]) {
    const works = await run(command, ["-I", "-c", "import sys; sys.exit(sys.version_info < (3, 9))"], { timeout: 10_000, windowsHide: true }).then(() => true, () => false);
    if (works) return command;
  }
  throw new Refusal("NOT_FOUND", "파이썬 3.9 이상을 찾지 못했습니다. 설치한 뒤 허브를 다시 시작하세요.");
}

/** 분석 결과를 폴더, 파일, 클래스가 모두 접힌 다이어그램으로 바꾼다 */
export async function buildMap(elk: Layouter, analysis: Analysis, { root, title }: { root: string; title: string }): Promise<Workflow> {
  if (analysis.files === 0) throw new Refusal("NOT_FOUND", `읽을 수 있는 파이썬 파일이 없습니다: ${root}`);
  const nodes = new Map<string, GraphNode>();
  const addGroup = (key: string, path: string, parent: string | null) => {
    if (!nodes.has(key)) nodes.set(key, createNode({ id: idOf(key), type: "group", label: path.slice(path.lastIndexOf("/") + 1), subtext: path, parentId: parent && idOf(parent), collapsed: true }));
    return key;
  };
  const addFile = (path: string) => {
    let folder: string | null = null;
    for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) folder = addGroup(`${path.slice(0, end)}/`, path.slice(0, end), folder);
    return addGroup(path, path, folder);
  };
  const owners = new Set(analysis.defs.map((d) => d.parent));
  for (const { id, path, line, parent } of analysis.defs) {
    const name = id.slice(path.length + 2);
    const ambiguous = analysis.ambiguous[id];
    nodes.set(id, createNode({
      id: idOf(id), label: name.slice(name.lastIndexOf(".") + 1), subtext: `${path}:${line}`, parentId: idOf(parent ?? addFile(path)),
      ...(owners.has(id) ? { type: "group", collapsed: true } : { type: "process" }),
      ...(ambiguous && { tags: [`모호한 호출 ${ambiguous}`] }),
    }));
  }
  nodes.set("", createNode({
    id: "import-info", type: "note", label: "분석 정보", size: { width: 320, height: 176 },
    subtext: `${root}\n${new Date().toLocaleString("ko-KR")} · 파일 ${analysis.files}개\n점선은 이름만 일치하는 추정 호출입니다. 재정의한 메서드, 콜백, 동적 호출은 빠질 수 있습니다.`,
  }));

  const parentOf = new Map([...nodes.values()].map((n) => [n.id, n.parentId]));
  const contains = (group: string, id: string) => {
    for (let p = parentOf.get(id) ?? null; p !== null; p = parentOf.get(p) ?? null) if (p === group) return true;
    return false;
  };
  const edges = analysis.calls
    .map(({ source, target, guessed }) => ({ source: idOf(source), target: idOf(target), guessed }))
    .filter(({ source, target }) => !contains(target, source))
    .map(({ source, target, guessed }, i) => createEdge({ id: `call-${i}`, source, target, line: guessed ? "dotted" : "solid" }));
  if (nodes.size > MAX_MAP_NODES || edges.length > MAX_EDGES) {
    throw new Refusal("LIMIT_EXCEEDED", `노드 ${nodes.size}개(최대 ${MAX_MAP_NODES}개), 연결 ${edges.length}개(최대 ${MAX_EDGES}개)라 그릴 수 없습니다. 하위 폴더를 지정하세요. ${largestFolders(analysis)}`);
  }
  return arrangeInside(elk, createWorkflow({ title, nodes: [...nodes.values()], edges }));
}

/** 전체 정렬은 접힌 그룹의 안쪽을 건드리지 않으므로, 펼쳤을 때를 위해 가장 안쪽 그룹부터 정렬한다 */
async function arrangeInside(elk: Layouter, doc: Workflow): Promise<Workflow> {
  const parentOf = new Map(doc.nodes.map((n) => [n.id, n.parentId]));
  const depth = (id: string) => {
    let n = 0;
    for (let p = parentOf.get(id)!; p !== null; p = parentOf.get(p)!) n++;
    return n;
  };
  const groups = doc.nodes.filter((n) => n.type === "group").map((n) => n.id).sort((a, b) => depth(b) - depth(a));
  for (const options of [...groups.map((groupId) => ({ groupId })), {}]) {
    const result = applyTx(doc, await layoutGraph(elk, doc, options));
    if (!result.ok) throw new Refusal(result.code, result.message);
    doc = result.doc;
  }
  return doc;
}

/** 읽을 수 있는 이름에 해시를 붙여, 잘리거나 바뀐 글자가 있어도 겹치지 않게 한다 */
function idOf(key: string): string {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return `${key.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 55)}-${hash}`;
}

function largestFolders({ defs }: Analysis): string {
  const paths = defs.map((d) => d.path.split("/").slice(0, -1));
  let shared = 0;
  while (paths[0]?.[shared] !== undefined && paths.every((p) => p[shared] === paths[0]![shared])) shared++;
  const counts = new Map<string, number>();
  for (const path of paths) {
    if (path.length === shared) continue;
    const folder = path.slice(0, shared + 1).join("/");
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([folder, count]) => `${folder} (${count}개)`).join(", ");
}
