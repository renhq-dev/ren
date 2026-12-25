import path from "node:path";
import { checkGeneratedArtifacts, writeGeneratedArtifacts } from "./compile.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const command = process.argv[2];

async function main() {
  if (command === "gen") {
    const result = await writeGeneratedArtifacts(ROOT);
    if (!result.ok) {
      for (const error of result.errors) console.error(`i18n:gen: ${error}`);
      process.exit(1);
    }
    console.log(`i18n:gen: wrote ${result.written.length} generated files`);
  } else if (command === "check") {
    const result = await checkGeneratedArtifacts(ROOT);
    if (!result.ok) {
      for (const error of result.errors) console.error(`i18n:check: ${error}`);
      console.error('Run "pnpm run i18n:gen" to regenerate i18n artifacts.');
      process.exit(1);
    }
    console.log("i18n:check: catalogs, glossaries, and generated files are up to date");
  } else {
    console.error("usage: node scripts/i18n/cli.mjs <gen|check>");
    process.exit(1);
  }
}

await main();
