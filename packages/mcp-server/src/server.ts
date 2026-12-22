import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, relative } from "node:path";
import { WebSocketServer } from "ws";
import { WorkflowFile } from "./file.ts";
import { Hub } from "./hub.ts";
import { handleMcp } from "./mcp.ts";
import { serveClient } from "./ws.ts";

export { Hub, WorkflowFile };

const MAX_MESSAGE = 256 * 1024 * 1024;

export interface HubServer { hub: Hub; port: number; close: () => Promise<void> }

/** 이 컴퓨터에서만 접근할 수 있는 허브를 연다. port가 0이면 빈 포트를 고른다 */
export async function startServer({ file, port, origins = [], web }: {
  file: string; port: number; /** 함께 제공할 웹 빌드 폴더 */ web?: string | undefined; /** 허브 자신 외에 허용할 웹 주소 */ origins?: string[];
}): Promise<HubServer> {
  const hub = await Hub.open(new WorkflowFile(file));
  const pages = web === undefined ? new Map<string, string>() : await listPages(web);
  const server = createServer((request, response) => {
    if (!isAllowed(request)) return response.writeHead(403).end();
    const path = request.url!.split("?", 1)[0]!;
    const handled = path === "/mcp" ? handleMcp(request, response, hub) : sendPage(response, pages.get(path));
    handled.catch((error) => {
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  sockets.on("connection", (socket) => serveClient(socket, hub));

  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (request.url !== "/ws" || !isAllowed(request)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client, request));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = (server.address() as AddressInfo).port;

  /**
   * 브라우저로 연 다른 사이트가 허브에 접근하지 못하게 한다. Host 검사는 DNS rebinding을,
   * Origin 검사는 교차 출처 요청을 막는다. Origin이 없는 요청은 브라우저가 아니므로 허용한다.
   */
  const hosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
  const trusted = new Set(
    [...[...hosts].map((host) => `http://${host}`), ...origins]
      .flatMap((origin) => [origin, origin.replace("//127.0.0.1", "//localhost")]),
  );
  function isAllowed({ headers }: IncomingMessage): boolean {
    return hosts.has(headers.host ?? "") && (headers.origin === undefined || trusted.has(headers.origin));
  }

  return {
    hub,
    port: actual,
    close: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await closed;
      await hub.idle();
    },
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml",
};

/** 요청 경로로 파일을 찾지 않고 시작할 때 만든 목록에서만 고르므로 폴더 밖을 읽을 수 없다 */
async function listPages(root: string): Promise<Map<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  const pages = new Map(files.map((path) => [`/${relative(root, path).replaceAll("\\", "/")}`, path]));
  const index = pages.get("/index.html");
  if (index) pages.set("/", index);
  return pages;
}

async function sendPage(response: ServerResponse, path: string | undefined): Promise<void> {
  if (path === undefined) return void response.writeHead(404).end();
  const body = await readFile(path);
  response.writeHead(200, {
    "Content-Type": MIME[extname(path)] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "frame-ancestors 'none'",
  }).end(body);
}
