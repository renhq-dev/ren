import {
  API_KEY_HARNESSES,
  CREDENTIALS_PLUGIN_ID,
  HARNESS_KEY_MODES,
} from "@ren/protocol/ren/credentials";
import { z } from "zod";
import { defineRenRpc } from "../rpc.js";

const harness = z.enum(API_KEY_HARNESSES);

export const viewRpc = defineRenRpc(CREDENTIALS_PLUGIN_ID, {
  name: "view",
  input: z.object({ harness }),
  output: z.unknown(),
});

export const saveRpc = defineRenRpc(CREDENTIALS_PLUGIN_ID, {
  name: "save",
  input: z.object({ harness, apiKey: z.string() }),
  output: z.unknown(),
});

export const removeRpc = defineRenRpc(CREDENTIALS_PLUGIN_ID, {
  name: "remove",
  input: z.object({ harness }),
  output: z.unknown(),
});

export const modeRpc = defineRenRpc(CREDENTIALS_PLUGIN_ID, {
  name: "mode",
  input: z.object({ harness, mode: z.enum(HARNESS_KEY_MODES) }),
  output: z.unknown(),
});
