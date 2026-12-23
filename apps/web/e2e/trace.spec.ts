import { expect, test, type Page } from "@playwright/test";
import { byId, card, edge, node, open, saved } from "./helpers.ts";

const doc = {
  nodes: [
    node("main", "process", 0, 0), node("mid", "process", 0, 150), node("leaf", "process", 0, 300), node("other", "process", 260, 0),
    node("outer", "group", 260, 150, { collapsed: true }), node("inner", "group", 24, 64, { parentId: "outer", collapsed: true }),
    node("deep", "process", 24, 64, { parentId: "inner" }),
  ],
  edges: [edge({ source: "main", target: "mid" }), edge({ source: "mid", target: "leaf" }), edge({ source: "deep", target: "mid" })],
};
const toggle = (page: Page) => page.getByRole("button", { name: "연결 추적 (T)" });
const dim = (page: Page, id: string) => card(page, id).locator("[data-dim]");
const list = (page: Page, name: RegExp) => page.getByRole("list", { name });

test("추적을 켜고 노드를 누르면 무관한 노드만 흐려진다", async ({ page }) => {
  await open(page, doc);
  await toggle(page).click();
  await expect(page.getByRole("status")).toContainText("노드를 하나 선택하면 연결을 추적합니다.");
  await card(page, "mid").click();
  await expect(dim(page, "other")).toHaveCount(1);
  for (const id of ["main", "mid", "leaf", "outer"]) await expect(dim(page, id), id).toHaveCount(0);
  await page.screenshot({ path: "e2e/.output/trace.png" });
  await card(page, "other").click();
  await expect(dim(page, "mid")).toHaveCount(1);
  await expect(dim(page, "other")).toHaveCount(0);
  await expect(page.locator(".react-flow__edge [data-dim]")).toHaveCount(3);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-dim]")).toHaveCount(0);
});

test("단계를 바꾸면 목록과 강조가 함께 바뀐다", async ({ page }) => {
  await open(page, doc);
  await toggle(page).click();
  await card(page, "leaf").click();
  await page.getByRole("button", { name: "1", exact: true }).click();
  await expect(list(page, /들어오는 연결/).getByRole("button")).toHaveText([/^mid/]);
  await expect(dim(page, "main")).toHaveCount(1);
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(list(page, /들어오는 연결/).getByRole("button")).toHaveText([/^mid.*1단계/, /^deep.*2단계/, /^main.*2단계/]);
  await expect(dim(page, "main")).toHaveCount(0);
});

test("목록에서 여러 겹 접힌 함수로 이동한다", async ({ page }) => {
  await open(page, doc);
  await toggle(page).click();
  await card(page, "mid").click();
  await list(page, /들어오는 연결/).getByRole("button", { name: /^deep/ }).click();
  await expect(card(page, "deep")).toHaveClass(/selected/);
  await expect(card(page, "deep")).toBeInViewport();
  const after = await saved(page);
  expect(["outer", "inner"].map((id) => byId(after, id))).toMatchObject([{ collapsed: false }, { collapsed: false }]);
});

test("추적은 문서를 바꾸지 않는다", async ({ page }) => {
  await open(page, doc);
  const before = await saved(page);
  await page.keyboard.press("t");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  await card(page, "mid").click();
  await page.getByRole("button", { name: "전체", exact: true }).click();
  await page.keyboard.press("t");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("[data-dim]")).toHaveCount(0);
  expect(await saved(page)).toEqual(before);
});

test("기준 노드를 지우면 강조가 풀린다", async ({ page }) => {
  const errors = await open(page, doc);
  await toggle(page).click();
  await card(page, "mid").click();
  await expect(dim(page, "other")).toHaveCount(1);
  await page.keyboard.press("Delete");
  await expect(card(page, "mid")).toHaveCount(0);
  await expect(page.locator("[data-dim]")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("입력 중의 t는 단축키가 아니다", async ({ page }) => {
  await open(page, doc);
  await card(page, "mid").click();
  await page.getByLabel("라벨").press("t");
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
});

test("목록은 소속 그룹을 함께 보여 주고, 멀리서 이동해도 글자가 읽히게 확대한다", async ({ page }) => {
  await open(page, { ...doc, nodes: [...doc.nodes, node("far", "process", 9000, 0)] });
  await toggle(page).click();
  await card(page, "mid").click({ force: true });
  const deep = list(page, /들어오는 연결/).getByRole("button", { name: /^deep/ });
  await expect(deep).toContainText("inner");
  await deep.click();
  await expect(card(page, "deep")).toBeInViewport();
  expect((await card(page, "deep").boundingBox())!.width).toBeGreaterThanOrEqual(150);
});
