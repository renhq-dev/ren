import { createHash } from "node:crypto";
import {
  runGitCommand,
  type GitCommandOptions,
  type GitCommandResult,
} from "../../utils/run-git-command.js";

interface Interpretation {
  config: string;
  attributes: Map<string, string[]>;
  rawUntrackedUnsafePaths: Set<string>;
  rawUntrackedConfigUnsafe: boolean;
  fingerprint: string;
}

const UNTRACKED_GIT_TRANSFORM_ATTRS = new Set([
  "filter",
  "diff",
  "binary",
  "text",
  "crlf",
  "eol",
  "working-tree-encoding",
  "ident",
]);

function hasRawUntrackedUnsafeConfig(configStdout: string): boolean {
  let start = 0;
  let autocrlf = "";
  let eol = "";
  while (start < configStdout.length) {
    let end = configStdout.indexOf("\0", start);
    if (end === -1) end = configStdout.length;
    const entry = configStdout.slice(start, end);
    start = end + 1;
    if (!entry) continue;
    const sep = entry.indexOf("\n");
    const key = (sep === -1 ? entry : entry.slice(0, sep)).toLowerCase();
    const value = (sep === -1 ? "true" : entry.slice(sep + 1)).trim().toLowerCase();
    if (key === "core.autocrlf") autocrlf = value;
    else if (key === "core.eol") eol = value;
  }
  if (autocrlf !== "" && autocrlf !== "false") return true;
  if (eol !== "" && eol !== "lf" && eol !== "native") return true;
  return false;
}

// Reuse depends on Git's interpretation, not just filesystem metadata. Ask Git
// for effective attributes/config and filtered blob identities without writing objects.
interface ReadGitInputsOptions {
  paths: string[];
  hashedPaths: ReadonlySet<string>;
  options: GitCommandOptions;
  literalContent?: ReadonlyMap<string, string>;
  configPromise?: Promise<GitCommandResult>;
}

export async function readGitInputs({
  paths,
  hashedPaths,
  options,
  literalContent = new Map(),
  configPromise,
}: ReadGitInputsOptions) {
  const regular = paths.filter((path) => hashedPaths.has(path));
  const [interpretation, blobs] = await Promise.all([
    readInterpretation(paths, options, configPromise),
    regular.length
      ? runGitCommand(["hash-object", "--stdin-paths"], {
          ...options,
          input: regular.map(quotePath).join("\n") + "\n",
        })
      : null,
  ]);
  if (blobs?.truncated) throw new Error("Git input identity exceeded the output budget");
  const hashes = blobs?.stdout.trim().split(/\r?\n/) ?? [];
  if (hashes.length !== regular.length) throw new Error("Git returned incomplete blob identities");
  const blobByPath = new Map(regular.map((path, index) => [path, hashes[index]]));
  const identities = new Map(
    paths.map((path) => [
      path,
      fingerprint([
        interpretation.config,
        interpretation.attributes.get(path) ?? [],
        blobByPath.get(path) ?? literalContent.get(path) ?? null,
      ]),
    ]),
  );
  return {
    identities,
    canSynthesizeUntrackedPatch: (filePath: string) =>
      !interpretation.rawUntrackedConfigUnsafe &&
      !interpretation.rawUntrackedUnsafePaths.has(filePath),
    hasInterpretationChanged: interpretationCheck(paths, options.cwd, interpretation.fingerprint),
  };
}

function interpretationCheck(
  paths: string[],
  cwd: string,
  baseline: string,
): () => Promise<boolean> {
  // Retain only the input description, never a comparison's patch/source pages.
  return async () => {
    const current = await readInterpretation(paths, {
      cwd,
      envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
    });
    return current.fingerprint !== baseline;
  };
}

async function readInterpretation(
  paths: string[],
  options: GitCommandOptions,
  configPromise?: Promise<GitCommandResult>,
): Promise<Interpretation> {
  if (!paths.length) {
    return {
      config: "",
      attributes: new Map(),
      rawUntrackedUnsafePaths: new Set(),
      rawUntrackedConfigUnsafe: false,
      fingerprint: "",
    };
  }
  const [config, result] = await Promise.all([
    configPromise ?? runGitCommand(["config", "--null", "--list"], options),
    runGitCommand(["check-attr", "--all", "-z", "--stdin"], {
      ...options,
      input: paths.join("\0") + "\0",
    }),
  ]);
  if (config.truncated || result.truncated)
    throw new Error("Git input identity exceeded the output budget");
  const attributes = new Map<string, string[]>();
  const rawUntrackedUnsafePaths = new Set<string>();
  const fields = result.stdout.split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 3) throw new Error("Git returned invalid attributes");
  for (let index = 0; index < fields.length; index += 3) {
    const filePath = fields[index];
    const attrName = fields[index + 1];
    const attrValue = fields[index + 2];
    const values = attributes.get(filePath) ?? [];
    values.push(JSON.stringify([attrName, attrValue]));
    attributes.set(filePath, values);
    if (UNTRACKED_GIT_TRANSFORM_ATTRS.has(attrName) && attrValue !== "unspecified") {
      rawUntrackedUnsafePaths.add(filePath);
    }
  }
  for (const values of attributes.values()) values.sort();
  const configIdentity = createHash("sha256").update(config.stdout).digest("hex");
  return {
    config: configIdentity,
    attributes,
    rawUntrackedUnsafePaths,
    rawUntrackedConfigUnsafe: hasRawUntrackedUnsafeConfig(config.stdout),
    fingerprint: fingerprint([
      configIdentity,
      paths.map((path) => [path, attributes.get(path) ?? []]),
    ]),
  };
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function quotePath(path: string): string {
  let quoted = '"';
  for (const byte of Buffer.from(path)) {
    quoted +=
      byte >= 32 && byte <= 126 && byte !== 34 && byte !== 92
        ? String.fromCharCode(byte)
        : `\\${byte.toString(8).padStart(3, "0")}`;
  }
  return quoted + '"';
}
