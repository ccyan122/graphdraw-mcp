import type { GraphNode, Size } from "@graph-draw/shared-schema";

type LeafType = Exclude<GraphNode["type"], "group">;

export const LABEL_LINE = 18;
export const SUBTEXT_LINE = 15;
const TAG_ROW = 22;

/** 모양 안에서 글자를 놓을 수 있는 영역의 여백 */
export function insets(type: LeafType, { width, height }: Size): { x: number; top: number; bottom: number } {
  switch (type) {
    case "process": return { x: 14, top: 8, bottom: 8 };
    case "decision": return { x: width * 0.2, top: height * 0.24, bottom: height * 0.24 };
    case "database": return { x: 14, top: 22, bottom: 10 };
    case "service": return { x: 24, top: 8, bottom: 8 };
    case "note": return { x: 14, top: 12, bottom: 10 };
  }
}

/**
 * 말줄임할 줄 수와 보여 줄 태그 수를 정한다. 줄바꿈 위치는 추정하지만
 * 실제로 자르는 것은 CSS라서 추정이 어긋나도 글자가 도형 밖으로 나가지 않는다.
 */
export function fit(node: Pick<GraphNode, "label" | "subtext" | "tags"> & { type: LeafType }, size: Size) {
  const pad = insets(node.type, size);
  const width = size.width - pad.x * 2;
  let height = size.height - pad.top - pad.bottom;

  const showTags = node.tags.length > 0 && height >= LABEL_LINE + TAG_ROW;
  if (showTags) height -= TAG_ROW;
  const reserve = node.subtext && height >= LABEL_LINE + SUBTEXT_LINE ? SUBTEXT_LINE : 0;
  const labelLines = Math.max(1, Math.floor((height - reserve) / LABEL_LINE));
  const used = Math.min(labelLines, estimateLines(node.label, width / 7.8)) * LABEL_LINE;
  const subtextLines = node.subtext ? Math.max(0, Math.floor((height - used) / SUBTEXT_LINE)) : 0;

  let tags = 0;
  if (showTags) {
    const widths = node.tags.map((t) => columns(t) * 6.2 + 12);
    const total = widths.reduce((sum, w) => sum + w + 4, -4);
    let room = total <= width ? Infinity : width - 30; // 다 들어가지 않으면 "+N" 자리를 남긴다
    for (const w of widths) {
      if (w > room) break;
      room -= w + 4;
      tags++;
    }
  }
  return { labelLines, subtextLines, tags };
}

/** 한글과 한자는 라틴 문자의 약 두 배 폭으로 센다 */
const columns = (text: string) => [...text].reduce((n, c) => n + (c > "\u1100" ? 2 : 1), 0);

/** theme.css처럼 띄어쓰기에서 줄을 바꾸고, 한 줄보다 긴 단어만 중간에서 자른다 */
function estimateLines(text: string, perLine: number): number {
  const max = Math.max(1, perLine);
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    lines++;
    let used = 0;
    for (const word of paragraph.split(" ")) {
      const width = columns(word);
      if (used > 0 && used + 1 + width > max) {
        lines++;
        used = 0;
      }
      used += width + (used > 0 ? 1 : 0);
      for (; used > max; used -= max) lines++;
    }
  }
  return lines;
}
