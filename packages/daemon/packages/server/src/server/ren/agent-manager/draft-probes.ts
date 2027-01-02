import { LRUCache } from "lru-cache";
import type { Logger } from "pino";
import type {
  AgentClient,
  AgentDraftControls,
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
} from "../../agent/agent-sdk-types.js";

type Commands = AgentSlashCommand[];
type Probe = { session: Promise<AgentSession>; commands: Promise<Commands> };

const commandKey = ({ provider, cwd }: AgentSessionConfig) => JSON.stringify([provider, cwd]);

export class DraftProbes {
  private readonly cache = new LRUCache<string, { commands: Commands; expires: number }>({
    max: 64,
  });
  private readonly pending = new Map<string, Promise<Commands>>();
  private readonly controlsCache = new LRUCache<string, AgentDraftControls>({
    max: 64,
    ttl: 60_000,
    perf: Date,
    ttlResolution: 0,
  });
  private readonly probes = new Map<string, Probe>();

  private readonly track: (task: Promise<void>) => void;
  private readonly close: (session: AgentSession) => Promise<void>;

  constructor(
    track: (task: Promise<void>) => void,
    close: (session: AgentSession) => Promise<void>,
  ) {
    this.track = track;
    this.close = close;
  }

  cached(config: AgentSessionConfig) {
    const cached = this.cache.get(commandKey(config));
    return cached && cached.expires > Date.now() ? cached.commands : undefined;
  }

  store(config: AgentSessionConfig, commands: Commands) {
    if (commands.length) {
      this.cache.set(commandKey(config), { commands, expires: Date.now() + 60_000 });
    }
    return commands;
  }

  private lookup(config: AgentSessionConfig) {
    const cached = this.cached(config);
    return cached ? Promise.resolve(cached) : this.pending.get(commandKey(config));
  }

  private remember(config: AgentSessionConfig, result: Promise<Commands>) {
    const key = commandKey(config);
    const pending = result
      .then((commands) => this.store(config, commands))
      .finally(() => this.pending.delete(key));
    this.pending.set(key, pending);
    return pending;
  }

  commands(client: AgentClient, config: AgentSessionConfig, requestKey: string) {
    const existing = this.lookup(config);
    if (existing) return existing;
    if (client.listCommands) return this.remember(config, client.listCommands(config));
    return this.open(client, config, requestKey).commands;
  }

  async controls(
    client: AgentClient,
    config: AgentSessionConfig,
    requestKey: string,
    logger: Logger,
    fromSession: (session: AgentSession) => AgentDraftControls,
  ): Promise<AgentDraftControls> {
    const start = performance.now();
    const cached = this.controlsCache.get(requestKey);
    const lookup = cached ? "cache" : client.listControls ? "direct" : "probe";
    try {
      if (cached) return cached;
      if (client.listControls) return await client.listControls(config);
      const session = await this.open(client, config, requestKey).session;
      const result = fromSession(session);
      this.controlsCache.set(requestKey, result);
      return result;
    } finally {
      logger.debug(
        { provider: config.provider, lookup, durationMs: Math.round(performance.now() - start) },
        "provider.controls.list",
      );
    }
  }

  open(client: AgentClient, config: AgentSessionConfig, requestKey: string): Probe {
    const existing = this.probes.get(requestKey);
    if (existing) return existing;
    const session = client.createSession(config, undefined, { persistSession: false });
    const commands =
      this.lookup(config) ??
      this.remember(
        config,
        session.then((opened) => {
          if (!opened.listCommands) {
            throw new Error(`Provider '${config.provider}' does not support listing commands`);
          }
          return opened.listCommands({ forDraft: true });
        }),
      );
    const probe = { session, commands };
    this.probes.set(requestKey, probe);
    this.track(
      Promise.allSettled([session, commands]).then(async ([opened]) => {
        this.probes.delete(requestKey);
        if (opened.status === "fulfilled") await this.close(opened.value);
      }),
    );
    return probe;
  }
}
