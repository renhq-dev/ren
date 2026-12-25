const WORKBENCH_SECTION_IDS = [
  "foundations",
  "scenarios",
  "motion",
  "buttons",
  "inputs",
  "overlays",
  "states",
  "timeline",
  "chrome",
] as const;

export type WorkbenchSectionId = (typeof WORKBENCH_SECTION_IDS)[number];
export type WorkbenchWidth = "full" | "820" | "390";
export type WorkbenchScenarioId = "needs_input" | "running" | "error";
export type WorkbenchSpeedId = "0.25" | "0.5" | "1";

export interface WorkbenchQueryState {
  section: WorkbenchSectionId | null;
  specimen: string | null;
  width: WorkbenchWidth;
  stress: boolean;
  scenario: WorkbenchScenarioId;
  speed: WorkbenchSpeedId;
  chroma: number;
}

const SECTION_SET = new Set<string>(WORKBENCH_SECTION_IDS);
const WIDTH_SET = new Set<string>(["full", "820", "390"]);
const SCENARIO_SET = new Set<string>(["needs_input", "running", "error"]);
const SPEED_SET = new Set<string>(["0.25", "0.5", "1"]);
const WORKBENCH_KEYS = [
  "design",
  "section",
  "specimen",
  "width",
  "stress",
  "copy",
  "scenario",
  "speed",
  "chroma",
] as const;

export function slugifySpecimen(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function speedRate(speed: WorkbenchSpeedId): number {
  return speed === "0.25" ? 0.25 : speed === "0.5" ? 0.5 : 1;
}

function clampChroma(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.min(120, Math.max(0, Math.round(value)));
}

export function parseWorkbenchQuery(search: string): WorkbenchQueryState {
  const params = new URLSearchParams(search);
  const rawSection = params.get("section")?.trim().toLowerCase() ?? "";
  const rawSpecimen = params.get("specimen")?.trim().toLowerCase() ?? "";
  const rawWidth = params.get("width")?.trim() ?? "";
  const rawStress = params.get("stress")?.trim().toLowerCase() ?? "";
  const rawCopy = params.get("copy")?.trim().toLowerCase() ?? "";
  const rawScenario = params.get("scenario")?.trim().toLowerCase() ?? "";
  const rawSpeed = params.get("speed")?.trim() ?? "";
  const rawChroma = params.get("chroma")?.trim() ?? "";

  const section = SECTION_SET.has(rawSection) ? (rawSection as WorkbenchSectionId) : null;
  const specimen = rawSpecimen ? slugifySpecimen(rawSpecimen) || null : null;
  const width: WorkbenchWidth = WIDTH_SET.has(rawWidth) ? (rawWidth as WorkbenchWidth) : "full";
  const stress = rawStress === "1" || rawStress === "true" || rawCopy === "stress";
  const scenario: WorkbenchScenarioId = SCENARIO_SET.has(rawScenario)
    ? (rawScenario as WorkbenchScenarioId)
    : "needs_input";
  const speed: WorkbenchSpeedId = SPEED_SET.has(rawSpeed) ? (rawSpeed as WorkbenchSpeedId) : "1";
  const parsedChroma = rawChroma === "" ? 100 : Number(rawChroma);

  return {
    section,
    specimen,
    width,
    stress,
    scenario,
    speed,
    chroma: clampChroma(parsedChroma),
  };
}

export function buildWorkbenchSearch(
  currentSearch: string,
  state: Partial<WorkbenchQueryState>,
): string {
  const params = new URLSearchParams(currentSearch);
  if (!params.has("design")) params.set("design", "");
  params.delete("copy");

  if (state.section !== undefined) {
    if (state.section && state.section !== "foundations") params.set("section", state.section);
    else params.delete("section");
  }
  if (state.specimen !== undefined) {
    if (state.specimen) params.set("specimen", slugifySpecimen(state.specimen));
    else params.delete("specimen");
  }
  if (state.width !== undefined) {
    if (state.width !== "full") params.set("width", state.width);
    else params.delete("width");
  }
  if (state.stress !== undefined) {
    if (state.stress) params.set("stress", "1");
    else params.delete("stress");
  }
  if (state.scenario !== undefined) {
    if (state.scenario !== "needs_input") params.set("scenario", state.scenario);
    else params.delete("scenario");
  }
  if (state.speed !== undefined) {
    if (state.speed !== "1") params.set("speed", state.speed);
    else params.delete("speed");
  }
  if (state.chroma !== undefined) {
    const next = clampChroma(state.chroma);
    if (next !== 100) params.set("chroma", String(next));
    else params.delete("chroma");
  }

  const encoded = params
    .toString()
    .replace(/^design=(?=&|$)/, "design")
    .replace(/&design=(?=&|$)/, "&design");
  return encoded ? `?${encoded}` : "?design";
}

export function stripWorkbenchSearch(currentSearch: string): string {
  const params = new URLSearchParams(currentSearch);
  for (const key of WORKBENCH_KEYS) params.delete(key);
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}
