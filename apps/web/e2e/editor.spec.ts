import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { byId, card, drag, edge, near, node, open, saved } from "./helpers.ts";

test("6종 노드를 만들고 연결한다", async ({ page }) => {
  const errors = await open(page);
  for (const name of ["프로세스", "조건", "데이터베이스", "서비스", "메모", "그룹"]) {
    await page.getByRole("button", { name: `${name} 추가` }).click();
    await page.keyboard.press("Escape");
  }
  const doc = await saved(page);
  expect(doc.nodes.map((n) => n.type).sort()).toEqual(["database", "decision", "group", "note", "process", "service"]);
  expect(errors).toEqual([]);
});

test("핸들을 끌어 연결하고, 도구 막대에서 끌어다 놓고, 빈 곳을 더블클릭해 만든다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0), node("b", "process", 400, 0)] });
  await card(page, "a").hover();
  await card(page, "a").locator(".react-flow__handle-right").dragTo(card(page, "b").locator(".react-flow__handle-left"));
  await page.getByRole("button", { name: "서비스 추가" }).dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 300, y: 150 } });
  await page.keyboard.press("Escape");
  await page.mouse.dblclick(900, 150);
  await page.keyboard.press("Escape");
  const doc = await saved(page);
  expect(doc.edges).toMatchObject([{ source: "a", target: "b" }]);
  expect(doc.nodes.map((n) => n.type)).toEqual(["process", "process", "service", "process"]);
});

test("노드와 엣지의 라벨, 설명, 태그를 더블클릭으로 고친다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0), node("b", "service", 450, 0)], edges: [edge({ id: "e", source: "a", target: "b", label: "old" })] });
  await card(page, "a").dblclick();
  await expect(page.locator(".editor")).toBeFocused();
  await page.keyboard.type("첫 줄");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("둘째 줄");
  await page.keyboard.press("Tab");
  await page.keyboard.type("설명");
  await page.keyboard.press("Tab");
  await page.keyboard.type("x, y, x");
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor")).toHaveCount(0);

  await page.locator(".link-label").dblclick();
  await page.keyboard.type("new");
  await page.keyboard.press("Tab");
  await page.keyboard.type("sub");
  await page.keyboard.press("Tab");
  await page.keyboard.type("t1");
  await page.mouse.click(200, 650); // 빈 캔버스를 눌러도 확정된다
  await expect(page.locator(".editor")).toHaveCount(0);

  const doc = await saved(page);
  expect(byId(doc, "a")).toMatchObject({ label: "첫 줄\n둘째 줄", subtext: "설명", tags: ["x", "y"] });
  expect(doc.edges[0]).toMatchObject({ label: "new", subtext: "sub", tags: ["t1"] });

  await card(page, "a").dblclick();
  await page.keyboard.type("버릴 내용");
  await page.keyboard.press("Escape");
  expect(byId(await saved(page), "a").label).toBe("첫 줄\n둘째 줄");
});

test("한글 조합 중의 Enter는 편집을 끝내지 않는다", async ({ page }) => {
  await open(page, { nodes: [node("a", "process", 0, 0)] });
  await card(page, "a").dblclick();
  await page.locator(".editor").evaluate((e) =>
    e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })));
  await expect(page.locator(".editor")).toBeFocused();
});

test("넘치는 내용은 말줄임되고, 클릭하면 확장되며, 문서는 바뀌지 않는다", async ({ page }) => {
  const long = { subtext: "아주 긴 설명입니다. ".repeat(12), tags: Array.from({ length: 12 }, (_, i) => `tag-${i}`) };
  await open(page, {
    nodes: [
      node("long", "process", 0, 0, { ...long, size: { width: 200, height: 96 } }), node("short", "process", 300, 0),
      node("diamond", "decision", 600, 0, long), node("db", "database", 0, 300, long), node("svc", "service", 300, 300, long), node("memo", "note", 600, 300, long),
    ],
  });
  const before = await page.evaluate(() => localStorage.getItem("graph-draw:doc"));
  const face = (id: string) => card(page, id).locator(".card-face");
  await expect(card(page, "long").getByText(/^\+\d+$/)).toBeVisible();
  const height = async (id: string) => (await face(id).boundingBox())!.height;

  const shortBefore = await height("short");
  await card(page, "short").click();
  expect(await height("short")).toBeCloseTo(shortBefore, 0);

  for (const id of ["long", "diamond", "db", "svc", "memo"]) {
    const closed = await height(id);
    // 접힌 상태에서 글자가 카드 밖으로 나오지 않는다
    const inside = await face(id).evaluate((f) => {
      const r = f.getBoundingClientRect();
      return [...f.querySelectorAll("p, li")].every((e) => e.getBoundingClientRect().bottom <= r.bottom + 1);
    });
    expect(inside, id).toBe(true);
    await card(page, id).click();
    await expect.poll(() => height(id), { message: id }).toBeGreaterThan(closed + 20);
    await expect(card(page, id).getByText("tag-11")).toBeVisible();
    if (id === "long") await page.screenshot({ path: "e2e/.output/expanded.png" });
    await page.mouse.click(20, 700);
    await expect.poll(() => height(id)).toBeCloseTo(closed, 0);
  }
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => localStorage.getItem("graph-draw:doc"))).toBe(before);
});

test("그룹에 넣고, 접고, 펼치고, 빼낸다. 놓는 순간 튀지 않는다", async ({ page }) => {
  await open(page, {
    nodes: [node("g", "group", 0, 0, { size: { width: 500, height: 300 } }), node("in", "process", 40, 80, { parentId: "g" }), node("a", "process", 600, 100), node("out", "process", 900, 100)],
    edges: [edge({ id: "e1", source: "a", target: "out" }), edge({ id: "e2", source: "in", target: "out" }), edge({ id: "e3", source: "in", target: "a" })],
  });
  const start = (await card(page, "a").boundingBox())!;
  const scale = start.width / 200;
  const dx = -340 * scale;
  await near(card(page, "a"), await drag(page, card(page, "a"), dx, 60 * scale), 1);
  let doc = await saved(page);
  expect(byId(doc, "a").parentId).toBe("g");
  const inner = byId(doc, "a").position;

  await page.getByRole("button", { name: "g 접기" }).click();
  await expect(card(page, "a")).toHaveCount(0);
  await expect(card(page, "g")).toContainText("노드 2, 내부 연결 1");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.locator(".link-label .count")).toHaveText("2");
  await page.screenshot({ path: "e2e/.output/collapsed.png" });

  await page.getByRole("button", { name: "g 펼치기" }).click();
  await expect(card(page, "a")).toBeVisible();
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  doc = await saved(page);
  expect(byId(doc, "a").position).toEqual(inner);

  await near(card(page, "a"), await drag(page, card(page, "a"), 0, 300 * scale), 1);
  expect(byId(await saved(page), "a").parentId).toBeNull();
});

test("접힌 자리에 노드를 두고 펼치면 겹치지 않고, Undo 한 번으로 돌아온다", async ({ page }) => {
  await open(page, {
    nodes: [node("g", "group", 0, 0, { collapsed: true }), node("in", "process", 40, 80, { parentId: "g" }), node("near", "process", 60, 120), node("side", "process", 260, 0)],
  });
  const before = await saved(page);
  await page.getByRole("button", { name: "g 펼치기" }).click();
  await expect(card(page, "in")).toBeVisible();
  const [g, a, b] = await Promise.all(["g", "near", "side"].map(async (id) => (await card(page, id).boundingBox())!));
  for (const other of [a!, b!]) {
    expect(other.x >= g!.x + g!.width || other.x + other.width <= g!.x || other.y >= g!.y + g!.height || other.y + other.height <= g!.y).toBe(true);
  }
  expect(byId(await saved(page), "in").position).toEqual({ x: 40, y: 80 });
  await page.keyboard.press("Control+z");
  await expect(card(page, "in")).toHaveCount(0);
  const { nodes } = await saved(page);
  expect(nodes).toEqual(before.nodes);
  await page.keyboard.press("Control+Shift+z");
  await expect(card(page, "in")).toBeVisible();
});

test("새로고침하면 복원되고, 저장한 JSON을 다시 열면 같다", async ({ page }) => {
  const errors = await open(page);
  await page.getByRole("button", { name: "예제 열기" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(9);
  const doc = await saved(page);
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(9);
  await expect(page.getByLabel("문서 제목")).toHaveValue("주문 처리");

  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  expect(download.suggestedFilename()).toBe("주문 처리.json");
  const file = await download.path();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(doc);

  await page.locator(".react-flow__pane").click({ position: { x: 30, y: 500 } });
  await card(page, "web").click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".react-flow__node")).toHaveCount(8);
  await page.locator("input[type=file]").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: await readFile(file) });
  await expect(page.locator(".react-flow__node")).toHaveCount(9);
  const reopened = await saved(page);
  expect({ ...reopened, revision: 0, updatedAt: "" }).toEqual({ ...doc, revision: 0, updatedAt: "" });

  await page.locator("input[type=file]").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(page.getByRole("status")).toContainText("bad.json");
  await expect(page.locator(".react-flow__node")).toHaveCount(9);
  expect(errors).toEqual([]);
});

test("읽을 수 없는 저장 내용은 지우지 않고 보관한다", async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem("graph-draw:doc")) localStorage.setItem("graph-draw:doc", "{broken"); });
  await open(page);
  await expect(page.getByRole("status")).toContainText("보관");
  expect(await page.evaluate(() => localStorage.getItem("graph-draw:doc:unreadable"))).toBe("{broken");
});

test("방향키 이동, 삭제, 묶인 연결, 크기 조절, 자동 정렬", async ({ page }) => {
  await open(page, {
    nodes: [node("g", "group", 0, 0, { collapsed: true }), node("x", "process", 30, 70, { parentId: "g" }), node("y", "process", 30, 170, { parentId: "g" }), node("b", "process", 420, 0)],
    edges: [edge({ id: "e1", source: "x", target: "b", label: "one" }), edge({ id: "e2", source: "y", target: "b" })],
  });
  await card(page, "b").click();
  await page.keyboard.press("ArrowRight");
  const moved = byId(await saved(page), "b").position.x;
  expect(moved).toBeGreaterThan(420);

  await drag(page, card(page, "b").locator(".resizer"), 40, 30);
  expect(byId(await saved(page), "b").size.width).toBeGreaterThan(200);

  await page.locator(".link-label").click();
  await expect(page.getByLabel("속성")).toContainText("묶인 연결 2개");
  await page.keyboard.press("Delete");
  await expect(page.getByRole("status")).toContainText("묶인 엣지");
  await page.getByRole("button", { name: "y에서 b 연결 삭제" }).click();
  await expect(page.locator(".link-label")).toHaveText("one");

  await page.getByRole("button", { name: "자동 정렬", exact: true }).click();
  await expect.poll(async () => byId(await saved(page), "b").position.x).not.toBe(moved);

  await page.keyboard.press("Escape");
  await card(page, "g").click();
  await page.keyboard.press("Delete");
  const doc = await saved(page);
  expect(doc.nodes.map((n) => [n.id, n.parentId])).toEqual([["x", null], ["y", null], ["b", null]]);
});

for (const kind of ["노드", "엣지"]) {
  test(`${kind}: 여러 줄을 입력해 입력창이 커져도 커서와 내용이 유지된다`, async ({ page }) => {
    await open(page, { nodes: [node("a", "process", 0, 0), node("b", "process", 450, 0)], edges: [edge({ id: "e", source: "a", target: "b", label: "old" })] });
    await (kind === "노드" ? card(page, "a") : page.locator(".link-label")).dblclick();
    const lines = ["1", "2", "3", "4", "5", "6", "7", "8"];
    for (const field of ["label", "subtext"] as const) {
      for (const line of lines) {
        await page.keyboard.type(line);
        if (line !== "8") await page.keyboard.press("Shift+Enter");
        await page.waitForTimeout(50); // 커진 크기가 화면에 반영될 시간
        const selected = await page.locator(".editor").evaluate((e: HTMLTextAreaElement) => e.selectionEnd - e.selectionStart);
        expect.soft(selected, `${field} ${line}번째 줄`).toBe(0);
      }
      await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Escape");
    const doc = await saved(page);
    const item = kind === "노드" ? byId(doc, "a") : doc.edges[0];
    expect(item).toMatchObject({ label: lines.join("\n"), subtext: lines.join("\n") });
  });
}

test("선택한 엣지의 끝점을 끌어 다른 노드로 옮긴다", async ({ page }) => {
  const errors = await open(page, {
    nodes: [node("a", "process", 0, 0), node("b", "process", 500, 0), node("c", "process", 500, 300), node("d", "decision", 0, 300), node("g", "group", 250, 500, { collapsed: true }), node("in", "process", 30, 70, { parentId: "g" })],
    edges: [edge({ id: "e", source: "a", target: "b", label: "keep", line: "dashed" }), edge({ id: "r", source: "a", target: "in", label: "rerouted" })],
  });
  const grip = (end: "source" | "target") => page.locator(`.react-flow__edge[data-id="e"] .react-flow__edgeupdater-${end}`);
  const dropOn = async (end: "source" | "target", x: number, y: number) => {
    const box = (await grip(end).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move((box.x + x) / 2, (box.y + y) / 2, { steps: 4 });
    await page.mouse.move(x, y, { steps: 4 });
    if (end === "target") await page.screenshot({ path: "e2e/.output/reconnect.png" });
    await page.mouse.up();
  };
  const handle = async (id: string, side: string) => {
    const box = (await card(page, id).locator(`.react-flow__handle-${side}`).boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  const current = async () => (await saved(page)).edges[0]!;

  await expect(grip("target")).toBeHidden();
  await page.locator(".link-label", { hasText: "keep" }).click();
  // 손잡이가 실제 선의 끝 가까이에 있다
  const b = (await card(page, "b").boundingBox())!;
  const at = (await grip("target").boundingBox())!;
  expect(Math.abs(at.x + at.width - b.x)).toBeLessThan(20);
  expect(Math.abs(at.y + at.height / 2 - (b.y + b.height / 2))).toBeLessThan(2);

  await dropOn("target", ...(await handle("c", "left")));
  expect(await current()).toMatchObject({ source: "a", target: "c", label: "keep", line: "dashed" });
  await dropOn("source", ...(await handle("d", "right")));
  expect(await current()).toMatchObject({ source: "d", target: "c" });
  await dropOn("target", 1100, 100); // 빈 곳에 놓으면 그대로 둔다
  expect(await current()).toMatchObject({ source: "d", target: "c" });
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await current()).toMatchObject({ source: "a", target: "b" });

  await page.locator(".link-label", { hasText: "rerouted" }).click();
  await expect(page.locator('.react-flow__edge.selected')).toHaveCount(1);
  await expect(page.locator('.react-flow__edge[data-id="r"] .react-flow__edgeupdater')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("다른 그룹으로 가는 선은 흐리고, 끝 노드를 선택하면 진해진다", async ({ page }) => {
  await open(page, {
    nodes: [
      node("g", "group", 0, 0, { size: { width: 560, height: 200 } }), node("a", "process", 24, 64, { parentId: "g" }),
      node("b", "process", 320, 64, { parentId: "g" }), node("c", "process", 700, 64),
    ],
    edges: [edge({ id: "in", source: "a", target: "b" }), edge({ id: "out", source: "b", target: "c", label: "저장" })],
  });
  const faint = (id: string) => page.locator(`.react-flow__edge[data-id="${id}"] [data-faint]`);
  await expect(faint("out")).toHaveCount(1);
  await expect(faint("in")).toHaveCount(0);
  await expect(faint("out")).toHaveCSS("opacity", "0.3");
  await expect(page.locator(".link-label", { hasText: "저장" })).toHaveCSS("opacity", "1");
  await card(page, "a").click();
  await expect(faint("out")).toHaveCount(1);
  await card(page, "c").click();
  await expect(faint("out")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(faint("out")).toHaveCount(1);
});
