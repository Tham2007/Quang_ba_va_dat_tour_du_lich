import { onRequest as handleApiRequest } from "./functions/api/v1/[[path]].js";
import { expireUnpaidBookings } from "./functions/_lib/booking_expiry.js";

const TOUR_IMAGE_MAP = {
  "korea-seoul-nami.jpg": "luxury-cruise-view.jpg",
  "danang-bana-hoian.jpg": "tour-da-nang.jpg",
  "phuquoc-honthom.jpg": "tour-phu-quoc.jpg",
  "sapa-fansipan.jpg": "tour-sapa.jpg",
  "seoul-autumn.jpg": "hero-bg.png",
  "namsan-tower.jpg": "luxury-cruise-view.jpg",
  "lotte-world.jpg": "hero-bg.png",
  "cau-vang-danang.jpg": "danang.png",
  "hoi-an-den-long.jpg": "tour-hue.jpg",
  "son-tra-linh-ung.jpg": "tour-da-nang.jpg",
  "sunset-town.jpg": "phuquoc.png",
  "cap-treo-hon-thom.jpg": "tour-phu-quoc.jpg",
  "fansipan-peak.jpg": "sapa.png",
  "cat-cat-waterfall.jpg": "tour-sapa.jpg"
};

function addSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function serveUploadedImage(request, env) {
  const key = decodeURIComponent(new URL(request.url).pathname.slice("/assets/images/uploads/".length));
  if (!key || key.includes("..") || !env.IMAGES) {
    return new Response("Not Found", { status: 404 });
  }
  const object = await env.IMAGES.get(key);
  if (!object) return new Response("Not Found", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(object.body, { headers });
}

async function serveTourImage(request, env) {
  const url = new URL(request.url);
  const filename = decodeURIComponent(url.pathname.split("/").pop() || "");
  const assetName = TOUR_IMAGE_MAP[filename] || "halong.png";
  const assetUrl = new URL(`/assets/images/${encodeURIComponent(assetName)}`, url);
  return env.ASSETS.fetch(new Request(assetUrl, request));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let response;

    if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
      response = await handleApiRequest({ request, env, ctx });
    } else if (url.pathname.startsWith("/assets/images/uploads/")) {
      response = await serveUploadedImage(request, env);
    } else if (/^\/images\/(tours|gallery)\//.test(url.pathname)) {
      response = await serveTourImage(request, env);
    } else if (env.ASSETS) {
      response = await env.ASSETS.fetch(request);
    } else {
      response = new Response("Static assets binding is not configured.", { status: 503 });
    }

    return addSecurityHeaders(response);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(expireUnpaidBookings(env.DB));
  }
};
