import type { GraphNode } from "@graph-draw/shared-schema";
import { Box, Cloud, Database, ExternalLink, Mail, Monitor, Server, Shield } from "lucide-react";

type Category = GraphNode["category"];

/** 색만으로 구분하지 않도록 분류마다 아이콘을 둔다 */
export const CATEGORIES: Record<Category, { name: string; Icon: typeof Box }> = {
  neutral: { name: "일반", Icon: Box },
  frontend: { name: "프론트엔드", Icon: Monitor },
  backend: { name: "백엔드", Icon: Server },
  data: { name: "데이터", Icon: Database },
  infra: { name: "인프라", Icon: Cloud },
  security: { name: "보안", Icon: Shield },
  messaging: { name: "메시징", Icon: Mail },
  external: { name: "외부 시스템", Icon: ExternalLink },
};

export function CategoryIcon({ category, className }: { category: Category; className?: string }) {
  if (category === "neutral") return null;
  const { name, Icon } = CATEGORIES[category];
  return <span className={className} title={name}><Icon size={12} aria-label={name} /></span>;
}
