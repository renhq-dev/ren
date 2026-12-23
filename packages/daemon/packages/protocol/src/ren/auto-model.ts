export type AutoPick =
  | { kind: "model"; provider: string; model: string }
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "not-installed" };
