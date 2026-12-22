import type { GraphNode, ProjectedEdge, Side, Size } from "@graph-draw/shared-schema";
import { getSmoothStepPath, Position } from "@xyflow/react";

export interface Box extends Size { x: number; y: number; /** 접힌 그룹은 사각형으로 그린다 */ shape: GraphNode["type"] }

type Point = { x: number; y: number };

const LANE_GAP = 20;
const SIDES: readonly Side[] = ["right", "left", "bottom", "top"];
const POSITION: Record<Side, Position> = {
  top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left,
};

/**
 * 마주 보는 면을 잇되, 그 길이 다른 노드 뒤로 지나가면 가장 덜 가리는 짧은 길로 바꾼다.
 * ponytail: 면과 꺾는 위치의 조합만 비교하는 근사. 빽빽한 그림에서 완전히 피하려면 격자 탐색이 필요하다
 */
export function route(source: Box, target: Box, edge: ProjectedEdge, labelAt: LabelAt = "middle", obstacles: readonly Obstacle[] = []) {
  const slot = edge.lane.index - (edge.lane.count - 1) / 2;
  if (edge.source === edge.target) return selfLoop(source, edge.lane.index);

  const member = edge.members.length === 1 ? edge.members[0]! : null;
  const fixedFrom = edge.rerouted.source ? null : (member?.sourceSide ?? null);
  const fixedTo = edge.rerouted.target ? null : (member?.targetSide ?? null);
  const [facingFrom, facingTo] = facingSides(source, target);
  const others = obstacles.filter((o) => o.id !== edge.source && o.id !== edge.target);

  const draw = (from: Side, to: Side, step: number) => {
    const [a, b] = anchors(source, from, target, to, slot * LANE_GAP);
    const options = {
      sourceX: a.x, sourceY: a.y, sourcePosition: POSITION[from],
      targetX: b.x, targetY: b.y, targetPosition: POSITION[to],
      // 나란한 엣지는 꺾는 위치도 벌려 라벨이 포개지지 않게 한다
      stepPosition: Math.min(0.85, Math.max(0.15, step + slot * 0.2)),
    };
    const points = corners(getSmoothStepPath({ ...options, borderRadius: 0 })[0]);
    let hits = 0;
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      const [p, q] = [points[i - 1]!, points[i]!];
      length += Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
      hits += others.filter((o) => crosses(p, q, o)).length;
    }
    return { options, points, hits, length };
  };

  let best = draw(fixedFrom ?? facingFrom, fixedTo ?? facingTo, 0.5);
  if (best.hits > 0) {
    for (const from of fixedFrom ? [fixedFrom] : SIDES) {
      for (const to of fixedTo ? [fixedTo] : SIDES) {
        for (const step of [0.5, 0.2, 0.8]) {
          const next = draw(from, to, step);
          if (next.hits < best.hits || (next.hits === best.hits && next.length < best.length)) best = next;
        }
      }
    }
  }
  const [path, x, y] = getSmoothStepPath({ ...best.options, borderRadius: 6 });
  return {
    path,
    ...labelPoint(best.points, labelAt, { x, y }),
    grips: [grip(best.points[0]!, best.points[1]!), grip(best.points.at(-1)!, best.points.at(-2)!)] as const,
  };
}

export interface Obstacle extends Size { id: string; x: number; y: number }
/** 갈라지는 엣지는 도착 쪽, 모이는 엣지는 출발 쪽에 라벨을 두어 어느 선의 것인지 드러낸다 */
export type LabelAt = "source" | "middle" | "target";

/** 재연결 손잡이의 중심. 노드의 연결점과 겹치지 않게 선을 따라 조금 떨어뜨린다 */
function grip(end: Point, next: Point): Point {
  const length = Math.hypot(next.x - end.x, next.y - end.y) || 1;
  const t = Math.min(18, length / 2) / length;
  return { x: end.x + (next.x - end.x) * t, y: end.y + (next.y - end.y) * t };
}

function labelPoint(points: Point[], at: LabelAt, middle: Point): Point {
  if (at === "middle" || points.length < 3) return middle;
  const [p, q] = at === "source" ? [points[0]!, points[1]!] : [points.at(-2)!, points.at(-1)!];
  return Math.abs(p.x - q.x) + Math.abs(p.y - q.y) < 48 ? middle : { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
}

/** 모서리를 둥글리지 않은 경로 문자열에서 꺾이는 점만 뽑는다 */
function corners(path: string): Point[] {
  const numbers = path.match(/-?\d+(\.\d+)?(e-?\d+)?/g)!.map(Number);
  const points: Point[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    const next = { x: numbers[i]!, y: numbers[i + 1]! };
    const [p, q] = [points.at(-2), points.at(-1)];
    if (q && q.x === next.x && q.y === next.y) continue;
    if (p && q && ((p.x === q.x && q.x === next.x) || (p.y === q.y && q.y === next.y))) points.pop();
    points.push(next);
  }
  return points;
}

const crosses = (p: Point, q: Point, box: Obstacle) =>
  Math.max(p.x, q.x) > box.x && Math.min(p.x, q.x) < box.x + box.width &&
  Math.max(p.y, q.y) > box.y && Math.min(p.y, q.y) < box.y + box.height;

const STRAIGHTEN = 24;

/** 마주 보는 두 점이 조금만 어긋나면 양쪽을 절반씩 옮겨 곧은 선으로 만든다 */
function anchors(source: Box, from: Side, target: Box, to: Side, lane: number): [Point, Point] {
  const [a, b] = [anchor(source, from, lane), anchor(target, to, lane)];
  const pair = [from, to].sort().join();
  const gap = pair === "left,right" ? b.y - a.y : pair === "bottom,top" ? b.x - a.x : 0;
  if (gap === 0 || Math.abs(gap) > STRAIGHTEN) return [a, b];
  return [anchor(source, from, lane + gap / 2), anchor(target, to, lane - gap / 2)];
}

/** 두 상자 사이의 간격이 더 넓은 축에서 마주 보는 면 */
export function facingSides(a: Box, b: Box): [Side, Side] {
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  const gapX = Math.abs(dx) - (a.width + b.width) / 2;
  const gapY = Math.abs(dy) - (a.height + b.height) / 2;
  if (gapX >= gapY) return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** 면의 가운데에서 lane만큼 비켜난, 실제 외곽선 위의 점 */
export function anchor(box: Box, side: Side, lane: number): { x: number; y: number } {
  const vertical = side === "left" || side === "right";
  const length = vertical ? box.height : box.width;
  const offset = Math.max(-length * 0.35, Math.min(length * 0.35, lane));
  const inset = outlineInset(box, vertical, Math.abs(offset));
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (side) {
    case "left": return { x: box.x + inset, y: cy + offset };
    case "right": return { x: box.x + box.width - inset, y: cy + offset };
    case "top": return { x: cx + offset, y: box.y + inset };
    case "bottom": return { x: cx + offset, y: box.y + box.height - inset };
  }
}

export const HEXAGON_CUT = 18;

function outlineInset(box: Box, vertical: boolean, offset: number): number {
  if (box.shape === "decision") return vertical ? offset * (box.width / box.height) : offset * (box.height / box.width);
  if (box.shape === "service" && vertical) return offset * (HEXAGON_CUT / (box.height / 2));
  return 0;
}

function selfLoop(box: Box, lane: number) {
  const reach = 36 + lane * 16;
  const right = box.x + box.width;
  const [y1, y2] = [box.y + box.height * 0.3, box.y + box.height * 0.7];
  const [x1, x2] = [right - loopInset(box, y1), right - loopInset(box, y2)];
  return {
    path: `M ${x1} ${y1} H ${right + reach - 6} q 6 0 6 6 V ${y2 - 6} q 0 6 -6 6 H ${x2}`,
    x: right + reach,
    y: box.y + box.height / 2,
    grips: [grip({ x: x1, y: y1 }, { x: right + reach, y: y1 }), grip({ x: x2, y: y2 }, { x: right + reach, y: y2 })] as const,
  };
}
const loopInset = (box: Box, y: number) => outlineInset(box, true, Math.abs(y - (box.y + box.height / 2)));
