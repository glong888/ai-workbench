import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { checkIdentityHealth } from "@/db/identity";
import { inWorkspace } from "@/lib/workspace";

export function GET() {
  try {
    inWorkspace(1, () => getDb().prepare("SELECT 1").get());
    checkIdentityHealth();
    return NextResponse.json({ status: "ok", service: "ai-workbench" });
  } catch {
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
