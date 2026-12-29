const HOLD =
  /getpaseo\/(?=paseo|zod-aot)paseo|getpaseo\/(?=zod-aot)|kiawin\/paseo[\w-]*|(?<![\w/])paseo\.sh\b|(?<=\/\/)paseo\.sh\b|-paseo\.\d|paseo-attachments|\bpaseo\.sharedMarker|[Xx]-[Pp]aseo-[Ii]nstall|@paseo\.(?:invalid|local)|@paseo-fixture/g;
const CONSTANT =
  "(?:MCP_SERVER_NAME|TOOL_CATALOG|TOOL_NAMES|TOOL_NAMESPACE|CONFIG_\\w+|STASH_PREFIX|LINK_SCHEME|CLI_PACKAGE|CLI_BIN_ENTRY|SKILL_OK|OK|MEMORY_\\d+|PI_REWIND_PROMPT_|PI_ENTRY_ID_\\w+)";
const COMMAND =
  "(?:daemon|start|stop|status|restart|reload|ls|run|send|inspect|archive|logs|wait|delete|agent|agents|workspace|project|plugin|plugins|provider|host|hosts|terminal|permit|usage|clone|import|attach|speech|script|schedule|heartbeat|hooks|hub|onboard|worktree|open|update|login|skills|\\.\\.\\.|<|--\\w[\\w-]*)";
const PROVIDER_HOLD = new RegExp(
  [
    /(?<![A-Z_])PASEO_(?:OK|SKILL_OK|MCP_SERVERS|ENTRY_CAPTURE|SUBMITTED_USER_ENTRY|COMMAND_RESULT|PI_\w+)\b/,
    /PASEO_EDXETH_\w+/,
    /(?<=["`]|model_providers\.)paseo:(?=[\w$])/,
    /\bpaseo\.db\b/,
    /(?<=commands\/)paseo/,
    /(?<=rpcID: ")paseo/,
    /(?<=sessionId: ")paseo/,
    /(?<=text: ")paseo/,
    /(?<=(?:sessionID|userAgent): ")paseo/,
    /(?<=\bkey: ")paseo(?=")/,
    /(?<=\bid: ['"])paseo(?=['"](?!, version: \d))/,
    /(?<=\.id === ")paseo(?=")/,
    /(?<=\.key === ")paseo/,
    /(?<=instructions\.(?:get|has|set)\(")paseo/,
    /\bpaseo(?= speak)/,
    /(?<=\{ name: ")paseo(?=", version)/,
    /(?<=clientName":")paseo/,
    /\bpaseo(?= home\b)/,
    /(?<=mcpServers":\{")paseo/,
    /\bpaseo\.(?:bridge|host)\b/,
    /\bpaseo_(?:phase\d|rewind|tree|capture_entries|instruction_snapshot|host_read_info)\w*/,
    /mcp__paseo_voice__/,
    /\bpaseo(?:TurnId|Extension|OutputSchema|StructuredOutput|ClientMessageId|Instructions|Integration|Tool|Plugin|McpTool)\b/,
    /\b(?:requires|await)PaseoPlugin\b|\bconfigureNativePaseoTools\b|\b(?:original|useTemp)PaseoHome\b/,
    /\b\w*PaseoExtension(?:File|Options|Listeners?)\b/,
  ]
    .map((rule) => rule.source)
    .join("|"),
  "g",
);
const MODULE = /paseo-(?=(?:home|env|tools|tool-[\w-]+|config[\w-]*|worktree[\w-]*|cli-path)\.)/g;
const PROVIDER_COMMAND = new RegExp(`(?<=\`)paseo\\b(?= )|\\bpaseo(?= ${COMMAND})`, "g");
const isProvider = (path) => /\/agent\/providers\/|^plugins\/[^/]*-provider\//.test(path);

const PATCH = /^patches\/(?:(@[^+]+)\+)?([^+]+)\+(.+)\.patch$/;

export function renamePath(path) {
  const [, scope, name, version] = PATCH.exec(path) ?? [];
  if (name) return `patches/${scope ? `${scope}__` : ""}${name}@${version}.patch`;
  return path
    .replace("/bin/paseo", "/bin/ren-daemon")
    .replace(/(^|[/-])paseo(?=[-./]|$)/g, "$1ren");
}

export function renameText(path, source) {
  const [, scope, name] = PATCH.exec(path) ?? [];
  if (name) return source.replaceAll(`node_modules/${scope ? `${scope}/` : ""}${name}/`, "");
  if (!/paseo/i.test(source)) return source;
  const held = [];
  const hold = (match) => `\uE000${held.push(match) - 1}\uE000`;
  let text = source.replaceAll("@getpaseo/", "@ren/").replace(HOLD, hold);
  if (isProvider(path)) {
    text = text
      .replace(PROVIDER_HOLD, hold)
      .replace(/(?:^\s*(?:\/\/|\/?\*)|\s\/\/ ).*$/gm, (line) => line.replace(/\bPaseo\b/g, hold))
      .replace(MODULE, "ren-")
      .replace(/(?<![\w.])paseo-(?=integration)/g, "ren-")
      .replace(/(?<!\.)\bpaseo\b(?=[-/])/g, hold)
      .replace(PROVIDER_COMMAND, hold);
  }
  text = text
    .replace(/(?<=[A-Z]_)PASEO_/g, "REN_")
    .replace(new RegExp(`\\bPASEO_(?=${CONSTANT}(?:\\b|\\$))`, "g"), "REN_")
    .replace(/PASEO_(?=(?:PORT|URL)\b)/g, "REN_DAEMON_SERVICE_")
    .replaceAll("PASEO_", "REN_DAEMON_")
    .replaceAll("PASEO", "REN")
    .replace(/(?<![\w)\]?])\.paseo(?![\w-])/g, ".ren-daemon")
    .replace(new RegExp(`(?<![\\w-])paseo (?=${COMMAND})`, "g"), "ren-daemon ")
    .replace(/(?<=["'])paseo(?=["'], ["'](?:hooks|daemon|ls|run)["'])/g, "ren-daemon")
    .replace(
      /(?<=bin\/)paseo\b|(?<=HOOK_CLI:-)paseo\b|"paseo"(?=: "bin\/)|(?<=\.name\(")paseo(?="\))|(?<=argv\[1\] \?\? ")paseo|(?<=argv \?\? \[")paseo", "paseo|(?<=`npx )paseo|(?<=else \()paseo/g,
      (match) => match.replaceAll("paseo", "ren-daemon"),
    )
    .replaceAll("getpaseo", "ren")
    .replace(/(?<=[A-Za-z_])Paseo|Paseo(?=[A-Z_])/g, "Ren")
    .replaceAll("Paseo", "ren")
    .replaceAll("paseo", "ren");
  return text.replace(/\uE000(\d+)\uE000/g, (_, index) => held[Number(index)]);
}
