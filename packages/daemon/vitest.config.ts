import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

process.env.NODE_ENV = "test";

export default defineConfig({
  resolve: {
    alias: [{ find: "@server", replacement: path.resolve(__dirname, "packages/server/src") }],
  },
  test: {
    env: {
      REN_DAEMON_GIT_MAX_PROCESSES_PER_SECOND: "10000",
    },
    exclude: [...configDefaults.exclude, "**/.claude/**", "**/.dev/**"],
  },
});
