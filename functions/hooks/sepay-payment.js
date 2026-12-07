import { handlePublicRoutes } from "../_lib/handlers_public.js";
import { jsonResponse } from "../_lib/http.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.DB) return jsonResponse({ detail: "D1 DB missing" }, 500);
  const res = await handlePublicRoutes(env.DB, env, request, "/webhooks/sepay");
  return res || jsonResponse({ detail: "Not found" }, 404);
}
