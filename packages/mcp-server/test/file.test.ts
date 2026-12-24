import { createNode, createWorkflow } from "@graph-draw/shared-schema";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkflowFile } from "../src/file.ts";
import { Hub } from "../src/hub.ts";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, stat: vi.fn(real.stat) };
});

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "file-")); });
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

test("파일을 교체한 뒤 상태를 읽지 못해도 저장한 변경을 거부하지 않는다", async () => {
  const path = join(dir, "main.json");
  await new WorkflowFile(path).save(createWorkflow());
  const hub = await Hub.open("main", new WorkflowFile(path));
  const add = (id: string) => hub.submit({
    txId: id, label: "test", origin: { kind: "web", clientId: "tester" },
    ops: [{ op: "node.add", node: createNode({ id, type: "process", label: id }) }],
  });
  const onDisk = async () => JSON.parse(await readFile(path, "utf8"));

  // 저장 전의 확인은 통과하고 교체한 뒤의 확인만 실패한다
  const before = await stat(path);
  vi.mocked(stat).mockResolvedValueOnce(before).mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
  expect((await add("a")).message).toMatchObject({ t: "applied", revision: 1 });
  expect(hub.doc).toEqual(await onDisk());

  vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await add("b")).message).toMatchObject({ t: "applied", revision: 2 });
  expect(hub.doc).toEqual(await onDisk());
  // 직접 쓴 파일인지 알 수 없으므로 사본을 하나 남기고, 그다음부터는 남기지 않는다
  await add("c");
  expect((await readdir(dir)).filter((name) => name.includes(".conflict-"))).toHaveLength(1);
});
