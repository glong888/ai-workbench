import { NextResponse } from "next/server";
import { boardAvatarUrl, findWorkspaceUser, getUserProfile } from "@/db/identity";
import { withWorkspace } from "@/lib/auth";

type Context = { params: Promise<{ id: string }> };

const readAvatar = withWorkspace(async (request, { params }: Context) => {
  try {
    const { id } = await params;
    const userId = Number(id);
    
    if (!Number.isInteger(userId) || userId < 1) {
      return NextResponse.json({ error: "用户 ID 无效" }, { status: 400 });
    }

    if (!findWorkspaceUser(userId)) return NextResponse.json({ error: "找不到成员" }, { status: 404 });
    const profile = getUserProfile(userId);
    const url = new URL(request.url);
    if (url.searchParams.has("v")) {
      const data = profile.avatarData;
      const match = data?.match(/^data:image\/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/]+=*)$/);
      if (!data || !match || `${url.pathname}${url.search}` !== boardAvatarUrl(userId, data)) {
        return new Response(null, { status: 404 });
      }
      const etag = `"${url.searchParams.get("v")}"`;
      if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(Buffer.from(match[2], "base64"), { headers: {
        etag, "Content-Type": `image/${match[1] === "jpg" ? "jpeg" : match[1]}`, "X-Content-Type-Options": "nosniff",
      } });
    }
    
    if (profile.avatarData) {
      return NextResponse.json({
        avatarData: profile.avatarData,
        isDefault: false,
      });
    }

    // 返回默认头像 ID（基于用户 ID 取模）
    const defaultAvatarId = ((userId - 1) % 5) + 1;
    return NextResponse.json({
      avatarData: `default-${defaultAvatarId}`,
      isDefault: true,
    });
  } catch {
    return NextResponse.json({ error: "获取头像失败" }, { status: 500 });
  }
});

export async function GET(request: Request, context: Context) {
  const response = await readAvatar(request, context);
  if (response.headers.has("etag")) {
    response.headers.set("Cache-Control", "private, no-cache");
    response.headers.set("Vary", "Cookie");
  }
  return response;
}
