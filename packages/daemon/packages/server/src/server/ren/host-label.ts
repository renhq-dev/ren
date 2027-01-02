import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { HostLabelSchema } from "@ren/protocol/hosts";
import { isRecord } from "@ren/protocol/ren/records";
import { writeJsonAtomic } from "./json-file.js";

export async function loadHostLabel(home: string): Promise<string | null> {
  try {
    const data = await readFile(join(home, "host-label.json"), "utf8");
    return HostLabelSchema.parse(JSON.parse(data)) || null;
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function saveHostLabel(home: string, value: string | null): Promise<string | null> {
  const label = HostLabelSchema.parse(value) || null;
  const file = join(home, "host-label.json");
  if (label) await writeJsonAtomic(file, label);
  else await rm(file, { force: true });
  return label;
}
