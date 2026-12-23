import { defineRpc } from "@ren/plugin";
import { API_KEY_HARNESSES, HARNESS_KEY_MODES } from "@ren/protocol/ren/credentials";
import { z } from "zod";

const harness = z.enum(API_KEY_HARNESSES);

export const viewRpc = defineRpc({
  name: "view",
  input: z.object({ harness }),
  output: z.unknown(),
});

export const saveRpc = defineRpc({
  name: "save",
  input: z.object({ harness, apiKey: z.string() }),
  output: z.unknown(),
});

export const removeRpc = defineRpc({
  name: "remove",
  input: z.object({ harness }),
  output: z.unknown(),
});

export const modeRpc = defineRpc({
  name: "mode",
  input: z.object({ harness, mode: z.enum(HARNESS_KEY_MODES) }),
  output: z.unknown(),
});
