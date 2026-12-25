import { beforeAll } from "vitest";
import { initI18n } from "../lib/i18n/runtime";

beforeAll(async () => {
  await initI18n();
});
