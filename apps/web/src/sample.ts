import { createEdge, createNode, createWorkflow, type Workflow } from "@graph-draw/shared-schema";

export const sample = (): Workflow => createWorkflow({
  title: "주문 처리",
  nodes: [
    createNode({ id: "web", type: "process", label: "웹 스토어", subtext: "React, SSR", category: "frontend" }),
    createNode({ id: "backend", type: "group", label: "주문 백엔드", subtext: "Kubernetes" }),
    createNode({ id: "gateway", type: "service", label: "API 게이트웨이", subtext: "인증, 요청 제한", category: "security", parentId: "backend" }),
    createNode({ id: "orders", type: "service", label: "주문 서비스", subtext: "주문 생성과 상태 관리", tags: ["node", "grpc"], category: "backend", parentId: "backend" }),
    createNode({ id: "stock", type: "decision", label: "재고 있음?", category: "backend", parentId: "backend" }),
    createNode({ id: "queue", type: "process", label: "이벤트 큐", subtext: "order.created", tags: ["kafka"], category: "messaging" }),
    createNode({ id: "db", type: "database", label: "주문 DB", subtext: "PostgreSQL 17", tags: ["primary"], category: "data" }),
    createNode({ id: "pay", type: "service", label: "결제 대행사", subtext: "외부 API", category: "external" }),
    createNode({ id: "memo", type: "note", label: "품절이면 결제 전에 안내", subtext: "결제 후 취소하면 수수료가 발생한다" }),
  ],
  edges: [
    createEdge({ source: "web", target: "gateway", label: "HTTPS" }),
    createEdge({ source: "gateway", target: "orders", label: "gRPC" }),
    createEdge({ source: "orders", target: "stock" }),
    createEdge({ source: "stock", target: "pay", label: "예" }),
    createEdge({ source: "stock", target: "memo", label: "아니요", line: "dashed" }),
    createEdge({ source: "orders", target: "db", label: "저장" }),
    createEdge({ source: "orders", target: "queue", label: "발행" }),
  ],
});
