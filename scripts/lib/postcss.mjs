import { createRequire } from "node:module";

const stylelintRequire = createRequire(import.meta.resolve("stylelint/package.json"));
export const postcss = stylelintRequire("postcss");
export const createSelectorParser = stylelintRequire("postcss-selector-parser");
