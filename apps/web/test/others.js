// Stands in for the API and the content Worker, and answers with what it was asked. Only "owner" is
// signed in, and one item is public.
const item = {
  id: "lesson",
  title: "<script>alert(1)</script>",
  summary: "</script><script>alert(2)</script>",
  tags: ["css"],
  version: 3,
  publishedAt: "2026-05-04T03:02:01.000Z",
  shareUrl: "https://site.example/a/lesson",
  versionUrl: "https://pages.example/a/lesson/v/3/",
  manifestUrl: "https://pages.example/a/lesson/v/3/manifest.json",
};

export default {
  fetch(request, env) {
    if (env.CLOSED) {
      return new Response(null, { status: 503, headers: { "X-KeepStuff-Maintenance": "true" } });
    }
    const { pathname: path, searchParams } = new URL(request.url);
    if (path === "/api/auth/trial" && env.TRIAL) return Response.json({ state: env.TRIAL });
    if (path === "/explore/index.json") return Response.json({ items: [item] });
    const { id, title, summary, publishedAt, version, tags, ...urls } = item;
    const lesson = { id, title, summary, publishedAt, version, visibility: "public", ...urls };
    if (/^\/a\/(lesson|older)\/latest\.json$/.test(path)) return Response.json(lesson);
    if (path === "/a/linked/latest.json" && searchParams.get("sk") === "key") {
      const shareUrl = "https://site.example/a/linked?sk=key";
      return Response.json({ ...lesson, visibility: "link", shareUrl });
    }
    if (path.endsWith("/latest.json")) return new Response(null, { status: 404 });
    const who = request.headers.get("Cf-Access-Jwt-Assertion");
    // As with an installation where people sign in with Google.
    if (path === "/admin/api/session" && who === null && request.headers.has("Cookie")) {
      if (request.headers.get("Cookie") === "session=owner") return Response.json({ ok: true });
      if (request.headers.get("Cookie") === "session=unknown") {
        return Response.json({ error: { code: "UNAVAILABLE" } }, { status: 503 });
      }
      const details = { signInPage: "/sign-in" };
      return Response.json({ error: { code: "UNAUTHORIZED", details } }, { status: 401 });
    }
    const isRefused = path === "/admin/api/session" && who !== "owner";
    return Response.json({ path, method: request.method, who }, { status: isRefused ? 401 : 200 });
  },
};
