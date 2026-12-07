import { proxyToBackend } from "../../../_shared/proxy.js";

export async function onRequest({ request, env }) {
  return proxyToBackend(request, env, ["GET", "HEAD"]);
}
