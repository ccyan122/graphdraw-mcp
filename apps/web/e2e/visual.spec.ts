import { expect, test } from "@playwright/test";
import { node, open } from "./helpers.ts";

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: 본문 글자 대비가 4.5:1 이상이다`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await open(page);
    await page.getByRole("button", { name: "예제 열기" }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(9);
    if (theme === "dark") await page.getByRole("button", { name: "블루프린트 격자로 바꾸기" }).click();
    await page.mouse.move(640, 60);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `e2e/.output/${theme}.png` });
    const ratios = await page.evaluate(() => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const luminance = (color: string) => {
        const [r, g, b] = rgb(color).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const contrast = (a: string, b: string) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi! + 0.05) / (lo! + 0.05);
      };
      return [...document.querySelectorAll<HTMLElement>(".card")].flatMap((card) => {
        const fill = getComputedStyle(card.querySelector(".shape > *")!).fill;
        return [...card.querySelectorAll<HTMLElement>(".label, .subtext")].map((e) => contrast(getComputedStyle(e).color, fill));
      });
    });
    expect(ratios.length).toBeGreaterThan(8);
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
  });
}

test("축소하면 격자 선도 배율만큼 가늘어진다", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("graph-draw:grid", "lines"));
  await open(page, { nodes: [node("a", "process", 0, 0), node("b", "process", 12000, 7500)] });
  const readZoom = () => page.locator(".react-flow__viewport").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).a);
  await expect.poll(readZoom).toBeLessThan(0.2); // 화면 맞춤이 끝나기를 기다린다
  const zoom = await readZoom();
  const widths = await page.locator(".react-flow__background-pattern").evaluateAll((lines) => lines.map((e) => parseFloat(getComputedStyle(e).strokeWidth)));
  expect(widths).toHaveLength(2);
  for (const width of widths) expect(width).toBeCloseTo(zoom, 2);
});

test("노드 300개에서 드래그 프레임 시간의 중앙값이 20ms 이하다", async ({ page }) => {
  const nodes = Array.from({ length: 300 }, (_, i) => node(`n${i}`, "process", (i % 20) * 240, Math.floor(i / 20) * 120, { subtext: "설명", tags: ["a", "b"] }));
  await open(page, { nodes });
  const box = (await page.locator('.react-flow__node[data-id="n150"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    let last = performance.now();
    const tick = (now: number) => { times.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 90; i++) await page.mouse.move(box.x + i * 3, box.y + Math.sin(i / 8) * 80);
  await page.mouse.up();
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  const median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!;
  console.log(`프레임 ${times.length}개, 중앙값 ${median.toFixed(1)}ms, 95% ${times[Math.floor(times.length * 0.95)]!.toFixed(1)}ms`);
  expect(median).toBeLessThanOrEqual(20);
});
