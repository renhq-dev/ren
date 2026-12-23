# @ren/client

TypeScript SDK for building integrations on top of a ren daemon.

The package is private and not on npm. Use it from this workspace as `@ren/client`.

```ts
import { createRenClient } from "@ren/client";

const client = createRenClient({ url: "ws://127.0.0.1:6768/ws" });
await client.connect();

const agent = await client.agents.create({
  config: { provider: "codex/gpt-5.5" },
  cwd: "/Users/me/dev/storefront",
  prompt: "Review the current diff and name the riskiest change.",
});

const result = await agent.waitForFinish();
console.log(result.lastMessage);

await client.close();
```

The public API is the package root. Imports under `@ren/client/internal/*` are unsupported implementation details used by ren's own packages.

`ren up` starts the app's daemon on `127.0.0.1:6768`. `ren-daemon start` on its own listens on `127.0.0.1:6767`.

The client is based on Paseo's, so Paseo's [SDK documentation](https://paseo.sh/docs/sdk) covers agents, workspaces, terminals, provider discovery, events, recipes, and the API reference. Read `@getpaseo/client` as `@ren/client`, and `Paseo` in type and function names as `Ren`. Runnable TypeScript patterns also live in [`examples/`](./examples/README.md).

## Runtime

The client needs a WebSocket implementation. Modern browsers and Node.js 22 provide one globally.

Use a WebSocket URL ending in `/ws`, such as `ws://127.0.0.1:6768/ws`. Pass `password` when the daemon requires authentication.

The client advertises its supported protocol capabilities by default. Optional `capabilities`
overrides extend or override that declaration.
Connecting alone does not subscribe to agent timelines or catalog events. See the
[event guide](https://paseo.sh/docs/sdk/events) for subscription lifetimes and timeline replacements.

## Stability

The high-level API exported from `@ren/client` is the supported surface. A newly added capability can require a newer daemon.
