import { ClientMessage, PROTOCOL, type ServerMessage } from "@graph-draw/shared-schema";
import type { WebSocket } from "ws";
import type { Hub } from "./hub.ts";

const INVALID = 1008;

export function serveClient(socket: WebSocket, hub: Hub): void {
  let clientId: string | null = null;
  let unsubscribe = () => {};
  const send = (message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  socket.on("error", (error) => console.warn(`클라이언트 연결 오류: ${error.message}`));
  socket.on("close", () => unsubscribe());
  socket.on("message", async (data) => {
    const json = parse(String(data));
    const parsed = ClientMessage.safeParse(json);
    if (!parsed.success) {
      // 어느 tx인지 알 수 있으면 그것만 거부해 나머지 편집은 이어 가게 한다
      const txId = (json as { txId?: unknown } | undefined)?.txId;
      if (clientId === null || typeof txId !== "string") return socket.close(INVALID, "invalid message");
      const [issue] = parsed.error.issues;
      return send({ t: "rejected", txId, code: "INVALID_MESSAGE", message: `${issue!.path.join(".")}: ${issue!.message}`, opIndex: null });
    }
    const message = parsed.data;
    if (message.t === "hello") {
      clientId = message.clientId;
      unsubscribe();
      send({ t: "welcome", protocol: PROTOCOL, doc: hub.doc });
      unsubscribe = hub.subscribe(send);
      return;
    }
    if (clientId === null) return socket.close(INVALID, "hello first");
    const { txId, label, ops } = message;
    const result = await hub.submit({ txId, label, ops, origin: { kind: "web", clientId } });
    // 새로 적용된 변경은 구독으로 전달된다
    if (result.repeated || result.message.t === "rejected") send(result.message);
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
