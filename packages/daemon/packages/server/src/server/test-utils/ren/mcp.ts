import { isRecord } from "@ren/protocol/ren/records";
import type { TestRenDaemon } from "../ren-daemon.js";

export async function callMcp(daemon: TestRenDaemon, agentId: string, method: string, params = {}) {
  const token = daemon.daemon.agentManager.getAgentMcpToken(agentId);
  const response = await fetch(`http://127.0.0.1:${daemon.port}/_internal/mcp/agents`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  const json = body.startsWith("{") ? body : (/^data: (.*)$/m.exec(body)?.[1] ?? "");
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed) || !isRecord(parsed.result))
    throw new Error(`Invalid MCP response: ${json}`);
  return parsed.result;
}
