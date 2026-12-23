import { expect, test, type Page } from "@playwright/test";
import { byId, card, edge, node, open, saved } from "./helpers.ts";

const nodes = [
  node("c", "process", 700, 0), node("a", "process", 0, 0), node("g", "group", 300, 0, { size: { width: 300, height: 260 } }),
  node("in2", "process", 40, 160, { parentId: "g" }), node("in1", "process", 40, 70, { parentId: "g" }), node("far", "process", 6000, 0),
];
const selected = (page: Page) => page.locator(".react-flow__node.selected").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.id).sort());
const viewport = (page: Page) => page.locator(".react-flow__viewport").evaluate((e) => { const m = new DOMMatrix(getComputedStyle(e).transform); return { x: m.e, y: m.f, zoom: m.a }; });
async function sweep(page: Page, from: [number, number], to: [number, number], button: "left" | "right" = "left") {
  await page.mouse.move(...from);
  await page.mouse.down({ button });
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(...to, { steps: 4 });
}

test("왼쪽 드래그는 범위를 선택하고, 선택한 노드를 함께 끌거나 하나를 편집할 수 있다", async ({ page }) => {
  await open(page, { nodes: nodes.filter((n) => n.id !== "far"), edges: [edge({ source: "a", target: "c" })] });
  const before = await viewport(page);
  const [a, g] = [(await card(page, "a").boundingBox())!, (await card(page, "g").boundingBox())!];
  await sweep(page, [a.x - 30, a.y - 30], [g.x + g.width + 15, g.y + g.height + 15]);
  await page.screenshot({ path: "e2e/.output/select.png" });
  await page.mouse.up();
  expect(await selected(page)).toEqual(["a", "g", "in1", "in2"]);
  expect(await viewport(page)).toEqual(before);

  await page.mouse.move(a.x + 40, a.y + 20);
  await page.mouse.down();
  await page.mouse.move(a.x + 45, a.y + 25);
  await page.mouse.move(a.x + 45, a.y + 125, { steps: 4 });
  await page.mouse.up();
  let doc = await saved(page);
  const moved = byId(doc, "a").position.y;
  expect(moved).toBeGreaterThan(50);
  expect(byId(doc, "g").position.y).toBe(moved);
  expect(byId(doc, "in1").position).toEqual({ x: 40, y: 70 }); // 그룹을 따라간다

  await page.keyboard.press("ArrowDown");
  doc = await saved(page);
  expect([byId(doc, "a").position.y, byId(doc, "g").position.y]).toEqual([moved + 5, moved + 5]);
  await card(page, "a").dblclick();
  await expect(page.locator(".editor")).toBeFocused();
});

test("오른쪽 드래그는 어디서 시작해도 화면만 옮긴다", async ({ page }) => {
  await open(page, { nodes: nodes.filter((n) => n.id !== "far") });
  const doc = await saved(page);
  await page.evaluate(() => document.addEventListener("contextmenu", (e) => Object.assign(window, { menu: !e.defaultPrevented })));
  const a = (await card(page, "a").boundingBox())!;
  for (const from of [[a.x + 40, a.y + 20], [100, 700]] as [number, number][]) {
    const before = await viewport(page);
    await sweep(page, from, [from[0] + 60, from[1] - 40], "right");
    await page.mouse.up({ button: "right" });
    const after = await viewport(page);
    expect([after.x - before.x, after.y - before.y, after.zoom - before.zoom].map(Math.round)).toEqual([60, -40, 0]);
    await page.mouse.move(600, 300); // 놓은 뒤에는 따라오지 않는다
    expect(await viewport(page)).toEqual(after);
  }
  expect(await page.evaluate(() => (window as unknown as { menu?: boolean }).menu)).toBe(false);
  expect(await selected(page)).toEqual([]);
  expect(await saved(page)).toEqual(doc);
});

test("방향키는 선택이 있으면 노드를, 없으면 화면을 옮긴다", async ({ page }) => {
  await open(page, { nodes });
  const before = await viewport(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  const after = await viewport(page);
  expect([after.x - before.x, after.y - before.y].map(Math.round)).toEqual([-60, -240]);
  await page.keyboard.press("Shift+ArrowUp");
  await card(page, "a").click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowUp");
  expect(byId(await saved(page), "a").position).toEqual({ x: 5, y: -20 });
  await page.getByLabel("라벨").fill("글자");
  await page.keyboard.press("ArrowLeft"); // 입력 중에는 커서만 움직인다
  await page.keyboard.press("Enter");
  expect(byId(await saved(page), "a")).toMatchObject({ label: "글자", position: { x: 5, y: -20 } });
});

test("Tab은 흐름 순서로 다음 노드를 선택하고, 화면 밖이면 보여 준다", async ({ page }) => {
  await open(page, { nodes });
  await card(page, "a").click();
  await page.keyboard.press("Control+Shift+ArrowUp"); // 조합 키는 무시한다
  for (const id of ["g", "in1", "in2", "c", "far", "a"]) {
    await page.keyboard.press("Tab");
    expect(await selected(page)).toEqual([id]);
    await expect(card(page, id)).toBeInViewport();
  }
  await page.keyboard.press("Shift+Tab");
  expect(await selected(page)).toEqual(["far"]);
  await page.keyboard.press("ArrowRight");
  expect(byId(await saved(page), "far").position.x).toBe(6005);

  await page.getByLabel("라벨").focus();
  await page.keyboard.press("Tab"); // 속성 패널에서는 다음 입력창으로 간다
  await expect(page.getByLabel("설명")).toBeFocused();
  expect(await selected(page)).toEqual(["far"]);
  await card(page, "far").focus();
  await page.keyboard.press("Escape");
  expect(await selected(page)).toEqual([]);
});
