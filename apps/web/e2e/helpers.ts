import { createEdge, createNode, createWorkflow, type GraphNode, type Workflow } from "@graph-draw/shared-schema";
import { expect, type Locator, type Page } from "@playwright/test";

export const KEY = "graph-draw:doc";
export { createEdge as edge };
export const node = (id: string, type: GraphNode["type"], x: number, y: number, extra: object = {}) =>
  createNode({ id, type, label: id, position: { x, y }, ...extra });

/** 허브 없이 연다. 연결은 되지만 응답하지 않는 소켓으로 대신한다 */
export async function open(page: Page, doc?: Partial<Workflow>) {
  await page.routeWebSocket(/:4517\/ws$/, () => {});
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) errors.push(m.text()); });
  if (doc) {
    await page.addInitScript(([key, value]) => {
      if (localStorage.getItem(key!) === null) localStorage.setItem(key!, value!);
    }, [KEY, JSON.stringify(createWorkflow(doc))]);
  }
  await page.goto("/");
  await expect(page.locator(".react-flow__viewport")).toBeAttached();
  if (doc?.nodes?.length) await expect(page.locator(".react-flow__node").first()).toBeVisible();
  return errors;
}

/** 자동 저장된 문서. 디바운스가 끝나도록 잠시 기다린다 */
export async function saved(page: Page): Promise<Workflow> {
  await page.waitForTimeout(400);
  return JSON.parse((await page.evaluate((key) => localStorage.getItem(key), KEY))!);
}
export const byId = (doc: Workflow, id: string) => doc.nodes.find((n) => n.id === id)!;
export const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

/** 놓기 직전의 화면 위치를 돌려준다 */
export async function drag(page: Page, target: Locator, dx: number, dy: number, at?: { x: number; y: number }) {
  const box = (await target.boundingBox())!;
  const [x, y] = [box.x + (at?.x ?? box.width / 2), box.y + (at?.y ?? box.height / 2)];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  const held = (await target.boundingBox())!;
  await page.mouse.up();
  return held;
}

export async function near(actual: Locator, expected: { x: number; y: number }, tolerance = 2) {
  const box = (await actual.boundingBox())!;
  expect(Math.abs(box.x - expected.x), `x ${box.x} vs ${expected.x}`).toBeLessThanOrEqual(tolerance);
  expect(Math.abs(box.y - expected.y), `y ${box.y} vs ${expected.y}`).toBeLessThanOrEqual(tolerance);
}
