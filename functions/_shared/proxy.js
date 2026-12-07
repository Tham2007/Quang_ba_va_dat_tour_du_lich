export async function proxyToBackend(request, env, allowedMethods) {
  if (allowedMethods && !allowedMethods.includes(request.method)) {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: allowedMethods.join(", ") }
    });
  }

  const configuredOrigin = typeof env.API_ORIGIN === "string" ? env.API_ORIGIN.trim() : "";
  if (!configuredOrigin) {
    return Response.json(
      { detail: "Cloudflare Pages is missing the API_ORIGIN environment variable." },
      { status: 503 }
    );
  }

  let upstreamOrigin;
  try {
    upstreamOrigin = new URL(configuredOrigin);
  } catch {
    return Response.json(
      { detail: "Cloudflare Pages API_ORIGIN must be a valid HTTPS origin." },
      { status: 500 }
    );
  }

  if (
    upstreamOrigin.protocol !== "https:" ||
    upstreamOrigin.username ||
    upstreamOrigin.password ||
    (upstreamOrigin.pathname !== "/" && upstreamOrigin.pathname !== "") ||
    upstreamOrigin.search ||
    upstreamOrigin.hash
  ) {
    return Response.json(
      { detail: "Cloudflare Pages API_ORIGIN must be an HTTPS origin without a path, query, credentials, or fragment." },
      { status: 500 }
    );
  }

  const incomingUrl = new URL(request.url);
  const upstreamUrl = new URL(upstreamOrigin.origin);
  upstreamUrl.pathname = incomingUrl.pathname;
  upstreamUrl.search = incomingUrl.search;

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");

  try {
    const upstreamResponse = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
      redirect: "manual"
    });

    return new Response(upstreamResponse.body, upstreamResponse);
  } catch (error) {
    console.error("Cloudflare Pages backend proxy request failed:", error);
    return Response.json(
      { detail: "The configured backend API could not be reached." },
      { status: 502 }
    );
  }
}
