/** Asks another Worker. If that fails, it is an outage, which whoever asked can wait out. */
export async function ask(service: Fetcher, request: Request): Promise<Response> {
  try {
    const response = await service.fetch(request);
    // The headers of a fetched response cannot be changed.
    return new Response(response.body, response);
  } catch (cause) {
    // The message may name the address, and a share link must stay out of the logs.
    console.error({ event: "service_failed", error: cause instanceof Error ? cause.name : "?" });
    return new Response("This can’t be opened right now. Please try again in a moment.", {
      status: 503,
      // Open share pages keep their content on a 503 and ask again later.
      headers: { "Cache-Control": "no-store", "Retry-After": "2" },
    });
  }
}
