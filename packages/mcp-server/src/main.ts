import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { startServer } from "./server.ts";

const { values } = parseArgs({
  options: {
    file: { type: "string", default: "workflow.json" },
    port: { type: "string", default: "4517" },
    web: { type: "string" },
    origin: { type: "string", multiple: true, default: [] },
  },
});
const file = resolve(values.file);

try {
  const server = await startServer({ file, port: Number(values.port), origins: values.origin, web: values.web });
  console.log(`허브: http://127.0.0.1:${server.port}  파일: ${file}`);
  if (values.web !== undefined) console.log(`브라우저에서 http://127.0.0.1:${server.port} 을(를) 여세요.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void server.close().then(() => process.exit(0)));
  }
} catch (error) {
  const { code, message } = error as NodeJS.ErrnoException;
  console.error(code === "EADDRINUSE"
    ? `포트 ${values.port}을(를) 다른 프로그램이 쓰고 있습니다. 이미 실행 중인 허브가 있는지 확인하세요.`
    : `허브를 시작하지 못했습니다. ${message}`);
  process.exit(1);
}
