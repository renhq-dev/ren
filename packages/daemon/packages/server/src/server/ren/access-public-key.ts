import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { writePrivateFileAtomicSync } from "../private-files.js";

export function getAccessPublicKey(home: string): string {
  const file = join(home, "access-public-key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const key = Buffer.from(ed25519.keygen().publicKey).toString("base64");
  writePrivateFileAtomicSync(file, key);
  return key;
}
