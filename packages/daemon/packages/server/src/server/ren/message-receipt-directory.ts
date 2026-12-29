import { existsSync } from "node:fs";
import { join } from "node:path";

export function messageReceiptDirectory(home: string): string {
  const requests = join(home, "agent-requests");
  return existsSync(requests) ? requests : join(home, "message-receipts");
}
