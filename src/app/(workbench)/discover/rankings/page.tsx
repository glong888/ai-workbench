import { Suspense } from "react";
import { AiRadarBoard } from "@/components/AiRadarBoard";

export default function DiscoverRankingsPage() {
  return (
    <Suspense fallback={<p className="empty">正在加载 AI 发现…</p>}>
      <AiRadarBoard />
    </Suspense>
  );
}
