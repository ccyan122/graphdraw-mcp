import { expect, test, type Page } from "@playwright/test";
import { byId, card, drag, edge, node, open, saved } from "./helpers.ts";

const long = { subtext: "아주 긴 설명입니다. ".repeat(12) };
const toast = (page: Page) => page.getByRole("status").filter({ has: page.locator(".panel") });
const center = async (page: Page, id: string) => {
  const box = (await card(page, id).boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

test("내용이 넘쳐 펼쳐진 노드도 크기를 조절할 수 있다", async ({ page }) => {
  const errors = await open(page, { nodes: [node("a", "process", 0, 0, long), node("b", "process", 500, 300)] });
  await card(page, "a").click();
  await expect(card(page, "a").locator(".card")).toHaveAttribute("data-open");
  await page.screenshot({ path: "e2e/.output/resizer.png" });
  await drag(page, card(page, "a").locator(".resizer"), 60, 40);
  const zoom = await page.locator(".react-flow__viewport").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a);
  const { size } = byId(await saved(page), "a");
  expect(Math.abs(size.width - (200 + 60 / zoom))).toBeLessThan(6);
  expect(Math.abs(size.height - (72 + 40 / zoom))).toBeLessThan(6);
  await expect(card(page, "a").locator(".card")).toHaveAttribute("data-open"); // 아직 넘치므로 다시 펼친다
  await card(page, "a").dblclick();
  await expect(page.locator(".resizer")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("그룹 위에 연달아 추가해도 포개지지 않는다", async ({ page }) => {
  await open(page, { nodes: [node("g", "group", 0, 0, { size: { width: 900, height: 600 } })] });
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "프로세스 추가" }).click();
    await page.keyboard.press("Escape");
  }
  const added = (await saved(page)).nodes.slice(1);
  expect(added.map((n) => n.parentId)).toEqual(["g", "g", "g"]);
  expect(new Set(added.map((n) => `${n.position.x},${n.position.y}`)).size).toBe(3);
});

test("조건 노드는 내용이 넘칠 때만 사각형으로 펼친다", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "조건 추가" }).click();
  await expect(page.locator(".editor")).toBeFocused();
  await expect(page.locator(".card")).toHaveAttribute("data-type", "decision");
  await page.screenshot({ path: "e2e/.output/decision.png" });
  await page.locator(".editor").fill("재고가 있는지 확인하고 결제 방법에 따라 다르게 처리한다 ".repeat(4));
  await expect(page.locator(".card")).toHaveAttribute("data-type", "process");
  await expect(page.locator(".editor")).toBeFocused();
});

test("속성 패널에 가려질 노드와 연결도 더블클릭으로 편집한다", async ({ page }) => {
  await open(page, {
    nodes: [node("a", "process", 0, 0), node("b", "process", 900, 0), node("c", "process", 900, 560)],
    edges: [edge({ id: "e", source: "b", target: "c", label: "선" })],
  });
  const panel = page.getByLabel("속성");
  await page.mouse.dblclick(...(await center(page, "b")), { delay: 60 });
  await expect(page.locator(".editor")).toBeFocused();
  expect((await panel.boundingBox())!.x).toBeLessThan(640);
  await page.screenshot({ path: "e2e/.output/panel-left.png" });
  await page.keyboard.press("Escape");
  await page.locator(".link-label").dblclick({ delay: 60 });
  await expect(page.locator(".editor")).toHaveValue("선");
  await page.keyboard.press("Escape"); // 편집 취소
  await page.keyboard.press("Escape"); // 선택 해제
  await expect(panel).toHaveCount(0);
  await card(page, "a").click();
  expect((await panel.boundingBox())!.x).toBeGreaterThan(640);
});

test("묶음 배지는 선택해도 크기가 같고, 목록에서 노드로 이동한다", async ({ page }) => {
  await open(page, {
    nodes: [
      node("a", "process", 0, 0), node("g", "group", 400, 0, { collapsed: true }), node("x", "process", 30, 70, { parentId: "g" }),
      node("y", "process", 30, 170, { parentId: "g" }), node("h", "group", 0, 300, { collapsed: true }), node("z", "process", 30, 70, { parentId: "h" }),
    ],
    edges: [edge({ source: "a", target: "x" }), edge({ source: "a", target: "y" }), edge({ id: "one", source: "a", target: "z", label: "하나" })],
  });
  const badge = page.locator(".link-label", { has: page.locator(".count") });
  const before = (await badge.boundingBox())!.width;
  await page.locator(".link-label", { hasText: "하나" }).click();
  await expect(page.getByLabel("시작 면")).toBeEnabled();
  await expect(page.getByLabel("끝 면")).toBeDisabled();
  await badge.click();
  expect((await badge.boundingBox())!.width).toBeCloseTo(before, 0);
  await page.getByRole("button", { name: "y(으)로 이동" }).click();
  await expect(card(page, "y")).toHaveClass(/selected/);
});

test("끝점을 같은 노드의 다른 점으로 옮기면 그 면에 고정한다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0), node("b", "process", 500, 0)], edges: [edge({ id: "e", source: "a", target: "b", label: "선" })] });
  await page.locator(".link-label").click();
  for (const [end, id, side] of [["target", "b", "bottom"], ["source", "a", "top"]] as const) {
    const from = (await page.locator(`.react-flow__edgeupdater-${end}`).boundingBox())!;
    const to = (await card(page, id).locator(`.react-flow__handle-${side}`).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 30, to.y + 30, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 4 });
    await page.mouse.up();
  }
  expect((await saved(page)).edges[0]).toMatchObject({ source: "a", target: "b", sourceSide: "top", targetSide: "bottom" });
});

test("펼친 그룹의 본문을 더블클릭하면 그 안에 노드를 만들고, 제목은 편집한다", async ({ page }) => {
  await open(page, { nodes: [node("g", "group", 0, 0, { size: { width: 700, height: 500 } })] });
  await page.mouse.dblclick(...(await center(page, "g")));
  await page.keyboard.press("Escape");
  const doc = await saved(page);
  expect(doc.nodes).toHaveLength(2);
  expect(doc.nodes[1]).toMatchObject({ type: "process", parentId: "g" });
  await card(page, "g").locator(".label").dblclick();
  await expect(page.locator(".editor")).toHaveValue("g");
});

test("추적 안내는 노드를 고르거나 추적을 끄면 사라진다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0)] });
  await page.keyboard.press("t");
  await expect(toast(page)).toContainText("노드를 하나 선택하면");
  await card(page, "a").click();
  await expect(toast(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("t");
  await page.keyboard.press("t");
  await expect(toast(page)).toHaveCount(1);
  await page.keyboard.press("t");
  await expect(toast(page)).toHaveCount(0);
});

test("정렬하는 동안 버튼을 막고, 끝나면 푼다", async ({ page }) => {
  const nodes = Array.from({ length: 300 }, (_, i) => node(`n${i}`, "process", (i % 20) * 220, Math.floor(i / 20) * 120));
  await open(page, { nodes, edges: nodes.slice(1).map((n, i) => edge({ source: `n${Math.floor(i / 3)}`, target: n.id })) });
  await page.getByRole("button", { name: "자동 정렬", exact: true }).click();
  await expect(page.getByRole("button", { name: "정렬하는 중" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "자동 정렬", exact: true })).toBeEnabled();
});

test("JSON을 열어 덮어쓰면 되돌리는 방법을 알린다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0)] });
  const doc = { ...(await saved(page)), id: "other", nodes: [] };
  await page.locator("input[type=file]").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(toast(page)).toContainText("Ctrl+Z");
  await expect(card(page, "a")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(card(page, "a")).toHaveCount(1);
});

test("전체 선택, 복사와 붙여넣기, 연결의 F2가 동작한다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0), node("b", "process", 400, 0)], edges: [edge({ id: "e", source: "a", target: "b", label: "선" })] });
  await page.locator(".link-label").click();
  await page.keyboard.press("F2");
  await expect(page.locator(".editor")).toHaveValue("선");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+a");
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  const doc = await saved(page);
  expect([doc.nodes.length, doc.edges.length]).toEqual([4, 2]);
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(2);
  await expect(card(page, "a")).not.toHaveClass(/selected/);
  await page.keyboard.press("Control+v"); // 이어서 붙여도 포개지지 않는다
  const { nodes } = await saved(page);
  expect(new Set(nodes.map((n) => `${n.position.x},${n.position.y}`)).size).toBe(6);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect((await saved(page)).nodes).toHaveLength(2);
});

test("그룹을 잘라내면 안의 노드까지 옮겨지고, 실행 취소로 돌아온다", async ({ page }) => {
  await open(page, {
    nodes: [node("g", "group", 0, 0), node("a", "process", 30, 70, { parentId: "g" }), node("b", "process", 30, 150, { parentId: "g" }), node("c", "process", 600, 0)],
    edges: [edge({ source: "a", target: "b" })],
  });
  const before = await saved(page);
  await card(page, "g").locator(".label").click();
  await page.keyboard.press("Control+x");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await page.keyboard.press("Control+v");
  const doc = await saved(page);
  const group = doc.nodes.find((n) => n.type === "group")!;
  expect(group.position).toEqual({ x: 0, y: 0 });
  expect(doc.nodes.filter((n) => n.parentId === group.id)).toHaveLength(2);
  expect(doc.edges).toHaveLength(1);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect((await saved(page)).nodes).toEqual(before.nodes);
  // 입력창에서는 글자만 잘라낸다
  await card(page, "c").click();
  const label = page.getByRole("textbox", { name: "라벨" });
  await label.press("Control+a");
  await label.press("Control+x");
  await expect(label).toHaveValue("");
  await expect(card(page, "c")).toBeVisible();
});

test("입력창의 복사는 글자만 다루고, 화면 밖의 노드를 복사하면 보이는 곳에 붙는다", async ({ page }) => {
  const errors = await open(page, { nodes: [node("a", "process", 0, 0)] });
  await card(page, "a").click();
  await page.keyboard.press("Control+c");
  const label = page.getByRole("textbox", { name: "라벨" });
  await label.fill("글자");
  await label.press("Control+v"); // 노드는 입력창에 붙지 않는다
  await expect(label).toHaveValue("글자");
  await label.press("Control+a");
  await label.press("Control+c");
  await label.press("End");
  await label.press("Control+v");
  await expect(label).toHaveValue("글자글자");
  await label.press("Escape");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Escape");
  for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect(card(page, "a")).not.toBeInViewport();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".react-flow__node.selected")).toBeInViewport({ ratio: 1 });
  expect((await saved(page)).nodes).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("Ctrl+K로 접힌 그룹 안의 노드를 찾아 이동한다", async ({ page }) => {
  const errors = await open(page, {
    nodes: [node("a", "process", 0, 0), node("g", "group", 4000, 0, { collapsed: true }), node("save", "process", 30, 70, { parentId: "g", tags: ["db"] }), node("load", "process", 30, 170, { parentId: "g", tags: ["db"] })],
  });
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "검색어" });
  await expect(input).toBeFocused();
  await input.fill("db");
  await expect(page.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await page.screenshot({ path: "e2e/.output/search.png" });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page, "load")).toHaveClass(/selected/);
  await expect(card(page, "load")).toBeInViewport();
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(card(page, "load")).toHaveClass(/selected/); // 검색창만 닫는다
  expect(errors).toEqual([]);
});
