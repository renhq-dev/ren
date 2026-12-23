import type { TerminalSession } from "./terminal.js";

/** A logical client. It outlives its connections, so a reconnect arrives as the same client. */
export interface TerminalClient {
  /** Set once the client is gone for good and can no longer reconnect. */
  closed: boolean;
  isConnected(source: object): boolean;
}

/** One connection of a client looking at terminals. */
export interface TerminalViewer {
  readonly source: object;
  readonly client: TerminalClient;
}

interface TerminalOwner {
  source: WeakRef<object>;
  client: TerminalClient;
}

/**
 * Which viewer holds a setting that every viewer of a terminal shares, such as its size. The last
 * claimant holds it. It keeps it through a reconnect, and nobody holds it once that client is gone.
 */
export class TerminalOwnership {
  private readonly owners = new WeakMap<TerminalSession, TerminalOwner>();

  claim(terminal: TerminalSession, viewer: TerminalViewer): void {
    this.owners.set(terminal, { source: new WeakRef(viewer.source), client: viewer.client });
  }

  /** Whether the viewer holds the setting, taking over from its own ended connection. */
  holds(terminal: TerminalSession, viewer: TerminalViewer): boolean {
    const owner = this.owners.get(terminal);
    if (!owner) return false;
    const source = owner.source.deref();
    if (source === viewer.source) return true;
    const vacated =
      owner.client.closed ||
      (owner.client === viewer.client && !(source && viewer.client.isConnected(source)));
    if (vacated) this.claim(terminal, viewer);
    return vacated;
  }
}
