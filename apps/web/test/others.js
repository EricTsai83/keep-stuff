// Stands in for the API and the content Worker, and answers with what it was asked. Only "owner" is
// signed in.
export default {
  fetch(request) {
    const path = new URL(request.url).pathname;
    const who = request.headers.get("Cf-Access-Jwt-Assertion");
    const isRefused = path === "/admin/api/session" && who !== "owner";
    return Response.json({ path, method: request.method, who }, { status: isRefused ? 401 : 200 });
  },
};
