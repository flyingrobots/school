// One call of a teacher's tool, made by a fake agent (bridge/testing/fake-agent.ts, the `mcp` step)
// the way the real CLI would, from the configuration the bridge gave the run:
//
//   bun mcp-call.ts <tool> <arguments as JSON> <the agent's own argv...>
//
// Claude Code's way: `--mcp-config <file>` names a JSON file whose `mcpServers.school` has the `url`
// and the `Authorization` header. Codex's way: `-c mcp_servers.school.url="<url>"` and
// `-c mcp_servers.school.bearer_token_env_var="<NAME>"`, the key in that environment variable. It
// sends one JSON-RPC `tools/call` and exits 0 only when the server answers 200.
import { readFileSync } from "node:fs";

const [tool, args, ...argv] = process.argv.slice(2);
if (tool === undefined || args === undefined) {
  console.error("usage: bun mcp-call.ts <tool> <arguments as JSON> <argv...>");
  process.exit(2);
}

let url: string | null = null;
let authorization: string | null = null;
const at = argv.indexOf("--mcp-config");
if (at !== -1) {
  const server = JSON.parse(readFileSync(argv[at + 1]!, "utf8")).mcpServers.school;
  url = server.url;
  authorization = server.headers.Authorization;
} else {
  const set: Record<string, string> = {};
  argv.forEach((a, i) => {
    if (a !== "-c") return;
    const [key, ...value] = argv[i + 1]!.split("=");
    set[key!] = JSON.parse(value.join("="));
  });
  url = set["mcp_servers.school.url"] ?? null;
  const name = set["mcp_servers.school.bearer_token_env_var"];
  authorization = name === undefined ? null : `Bearer ${process.env[name] ?? ""}`;
}
if (url === null || authorization === null) {
  console.error("mcp-call: no MCP server named school in this agent's configuration");
  process.exit(3);
}

const r = await fetch(url, {
  method: "POST",
  headers: { authorization, "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: JSON.parse(args) } }),
});
process.exit(r.status === 200 ? 0 : 4);
