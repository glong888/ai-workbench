import { NextResponse, type NextRequest } from "next/server";
import { workbenchDestination } from "@/lib/navigation";

// Only the server layout decides whether a login is required.
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  const { pathname, search } = request.nextUrl;
  headers.set("x-aiw-destination", workbenchDestination(pathname + search));
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/ai/:path*", "/finance", "/subscriptions", "/settings/:path*", "/resources", "/information", "/discover/:path*", "/team/:path*"],
};
