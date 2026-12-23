import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
} from "../src/validation/ws-outbound-envelope.ts";
import { generateMessageDefaultsModule } from "./extract-message-defaults.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultsOutput = resolve(packageRoot, "src/generated/validation/message-defaults.ts");

const generatedDefaults = generateMessageDefaultsModule({
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
});
await rm(dirname(defaultsOutput), { recursive: true, force: true });
await mkdir(dirname(defaultsOutput), { recursive: true });
await writeFile(defaultsOutput, generatedDefaults.content);

console.info(
  `generated ${relative(packageRoot, defaultsOutput)}: ${generatedDefaults.outboundCount} outbound + ${generatedDefaults.inboundCount} inbound default tables`,
);
