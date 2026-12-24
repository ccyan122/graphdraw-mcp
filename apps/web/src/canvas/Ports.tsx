import type { Size } from "@graph-draw/shared-schema";
import { Handle, NodeResizeControl, Position } from "@xyflow/react";

/** 어느 쪽에서든 연결을 시작하고 끝낼 수 있다(ConnectionMode.Loose) */
export const Ports = () => [Position.Top, Position.Right, Position.Bottom, Position.Left].map((side) => (
  <Handle key={side} id={side} type="source" position={side} />
));

/** 왼쪽이나 위로 늘리면 자식의 상대 좌표가 모두 바뀌므로 오른쪽 아래 모서리만 쓴다 */
export const Resizer = ({ min, onStart, onEnd }: { min: Size; onStart?: () => void; onEnd: (size: Size) => void }) => (
  <NodeResizeControl
    className="resizer"
    position="bottom-right"
    minWidth={min.width}
    minHeight={min.height}
    onResizeStart={() => onStart?.()}
    onResizeEnd={(_, { width, height }) => onEnd({ width, height })}
  />
);
