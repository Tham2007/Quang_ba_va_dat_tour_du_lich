import { jsonResponse } from "../../_lib/http.js";
import { handlePublicRoutes } from "../../_lib/handlers_public.js";
import { handleAdminRoutes } from "../../_lib/handlers_admin.js";

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Allow": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
        "Cache-Control": "no-store"
      }
    });
  }

  const db = env.DB;
  if (!db) {
    return jsonResponse({ detail: "Cloudflare D1 binding (DB) chưa được cấu hình." }, 503);
  }

  const url = new URL(request.url);
  const subPath = url.pathname.replace(/^\/api\/v1/, "") || "/";

  try {
    const pubRes = await handlePublicRoutes(db, env, request, subPath);
    if (pubRes) return pubRes;

    const admRes = await handleAdminRoutes(db, env, request, subPath);
    if (admRes) return admRes;

    return jsonResponse({ detail: "API endpoint không tồn tại." }, 404);
  } catch (err) {
    if (err instanceof SyntaxError) {
      return jsonResponse({ detail: "Dữ liệu JSON không hợp lệ." }, 400);
    }
    console.error("[CLOUDFLARE API ERROR]", subPath, err);
    return jsonResponse({ detail: "Lỗi máy chủ Cloudflare D1." }, 500);
  }
}
