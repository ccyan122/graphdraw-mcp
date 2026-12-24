import { ClientMessage, Id, type ServerMessage } from "@graph-draw/shared-schema";
import type { WebSocket } from "ws";
import { Refusal } from "./hub.ts";
import type { Workspace } from "./workspace.ts";

const INVALID = 1008;
const INTERNAL_ERROR = 1011;

export function serveClient(socket: WebSocket, workspace: Workspace): void {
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
      const txId = Id.safeParse((json as { txId?: unknown } | null | undefined)?.txId);
      if (clientId === null || !txId.success) return socket.close(INVALID, "invalid message");
      const [issue] = parsed.error.issues;
      return send({ t: "rejected", txId: txId.data, code: "INVALID_MESSAGE", message: `${issue!.path.join(".")}: ${issue!.message}`, opIndex: null });
    }
    const message = parsed.data;
    if (message.t === "hello") {
      clientId = message.clientId;
      unsubscribe();
      send(workspace.welcome());
      unsubscribe = workspace.subscribe(send);
      return;
    }
    if (clientId === null) return socket.close(INVALID, "hello first");
    try {
      // 새로 적용된 변경과 바뀐 탭은 구독으로 전달된다
      if (message.t === "tab.create") await workspace.create(message.doc);
      else if (message.t === "tab.goto") await workspace.goto(message.tabId);
      else if (message.t === "tab.close") await workspace.close(message.tabId);
      else {
        const { tabId, txId, label, ops } = message;
        const result = await workspace.hub(tabId).submit({ txId, label, ops, origin: { kind: "web", clientId } });
        if (result.repeated || result.message.t === "rejected") send(result.message);
      }
    } catch (error) {
      if (!(error instanceof Refusal)) {
        // 여기서 다시 던지면 허브 전체가 종료된다. 연결을 닫으면 웹이 다시 접속해 문서를 새로 받는다
        console.error("메시지 처리 실패", error);
        return socket.close(INTERNAL_ERROR, "internal error");
      }
      const { code, message: reason } = error;
      send(message.t === "tx" ? { t: "rejected", txId: message.txId, code, message: reason, opIndex: null } : { t: "failed", message: reason });
    }
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
