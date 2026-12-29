import { z } from "zod";
import { JsonWireValueSchema } from "./provider-config.js";

/** Plugin-owned data on an agent, workspace or account. ren stores it and never reads a key. */
export const EntityMetadataSchema = z.record(z.string(), JsonWireValueSchema);
