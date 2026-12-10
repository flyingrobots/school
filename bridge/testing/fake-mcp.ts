// A fake of School's teacher tools endpoint (RFC 11 §5.4) for the bridge's tests: it answers any
// JSON-RPC `tools/call` POSTed to /mcp with a text result, and records each call's tool name and
// Authorization header. It contacts nothing and checks no key: the bridge's tests ask only whether
// the agent reached it with the key the bridge was given. Listens on 127.0.0.1, port 0.
export type McpCall = { tool: string; authorization: string | null };
export type FakeMcp = { url: string; calls: McpCall[]; stop(): Promise<void> };

export function fakeMcp(): FakeMcp {
  const calls: McpCall[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method !== "POST" || new URL(req.url).pathname !== "/mcp") return new Response("not found", { status: 404 });
      const body = (await req.json()) as { id?: unknown; method?: unknown; params?: { name?: unknown } };
      if (body.method !== "tools/call" || typeof body.params?.name !== "string") return Response.json({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32601, message: "only tools/call" } }, { status: 400 });
      calls.push({ tool: body.params.name, authorization: req.headers.get("authorization") });
      return Response.json({ jsonrpc: "2.0", id: body.id ?? null, result: { content: [{ type: "text", text: "a result" }] } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/mcp`, calls, stop: () => server.stop(true) };
}
