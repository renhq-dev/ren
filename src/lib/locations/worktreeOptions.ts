import { isRecord } from "@ren/protocol/ren/records";
import type { RenWorkspaceCreateOptions } from "@ren/client";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export type NewWorktreeOptions =
  | { mode: "branch-off"; branchName?: string; baseBranch?: string }
  | { mode: "checkout-branch"; branch: string }
  | { mode: "checkout-pr"; prNumber: number };

export type NewWorktreeMode = NewWorktreeOptions["mode"];

export interface NewWorktreeForm {
  mode: NewWorktreeMode;
  branchName: string;
  baseBranch: string;
  branch: string;
  prNumber: string;
}

const INVALID_BRANCH_NAME =
  /[\s~^:?*[\\\x7f]|\.\.|@\{|\/\/|^[-/.]|\/\.|[/.]$|\.lock(?:\/|$)|^(?:@|HEAD)$/;

const cleanText = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

function isPrNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function normalizeWorktreeOptions(rec: unknown): NewWorktreeOptions | null {
  if (!isRecord(rec)) return null;
  if (rec.mode === "checkout-branch") {
    const branch = cleanText(rec.branch);
    return branch ? { mode: "checkout-branch", branch } : null;
  }
  if (rec.mode === "checkout-pr") {
    const { prNumber } = rec;
    if (!isPrNumber(prNumber)) return null;
    return { mode: "checkout-pr", prNumber };
  }
  if (rec.mode !== "branch-off") return null;
  const branchName = cleanText(rec.branchName);
  const baseBranch = cleanText(rec.baseBranch);
  if (!branchName && !baseBranch) return null;
  return {
    mode: "branch-off",
    ...(branchName ? { branchName } : {}),
    ...(baseBranch ? { baseBranch } : {}),
  };
}

export function worktreeFormFrom(options: NewWorktreeOptions | null): NewWorktreeForm {
  return {
    mode: options?.mode ?? "branch-off",
    branchName: (options?.mode === "branch-off" && options.branchName) || "",
    baseBranch: (options?.mode === "branch-off" && options.baseBranch) || "",
    branch: options?.mode === "checkout-branch" ? options.branch : "",
    prNumber: options?.mode === "checkout-pr" ? String(options.prNumber) : "",
  };
}

export function parseWorktreeForm(
  form: NewWorktreeForm,
  translator: Translator = i18n(),
): { options: NewWorktreeOptions | null; error: null } | { options: null; error: string } {
  const fail = (error: string) => ({ options: null, error });
  if (form.mode === "checkout-pr") {
    const digits = form.prNumber.trim().match(/^#?(\d+)$/)?.[1];
    const prNumber = Number(digits);
    if (!isPrNumber(prNumber)) {
      return fail(translator.t("locations.worktree.error.invalidPrNumber"));
    }
    return { options: { mode: "checkout-pr", prNumber }, error: null };
  }
  const checkout = form.mode === "checkout-branch";
  const branch = (checkout ? form.branch : form.branchName).trim();
  if (checkout && !branch) return fail(translator.t("locations.worktree.error.branchRequired"));
  if (INVALID_BRANCH_NAME.test(branch)) {
    return fail(translator.t("locations.worktree.error.invalidBranch", { branch }));
  }
  return { options: normalizeWorktreeOptions(form), error: null };
}

export function buildWorktreeSource(
  projectId: string,
  options: NewWorktreeOptions | null | undefined,
): RenWorkspaceCreateOptions["source"] {
  const base = { kind: "worktree", projectId } as const;
  if (options?.mode === "checkout-branch") {
    return { ...base, action: "checkout", refName: options.branch };
  }
  if (options?.mode === "checkout-pr") {
    return {
      ...base,
      action: "checkout",
      checkoutSource: { kind: "change_request", number: options.prNumber },
    };
  }
  return {
    ...base,
    action: "branch-off",
    ...(options?.branchName ? { branchName: options.branchName } : {}),
    ...(options?.baseBranch ? { refName: options.baseBranch } : {}),
  };
}

export function withDefaultBase(
  options: NewWorktreeOptions | null,
  baseBranch: string | undefined,
): NewWorktreeOptions | null {
  if (!baseBranch) return options;
  if (!options) return { mode: "branch-off", baseBranch };
  if (options.mode !== "branch-off" || options.baseBranch) return options;
  return { ...options, baseBranch };
}

export function describeWorktreeOptions(
  options: NewWorktreeOptions,
  translator: Translator = i18n(),
): string {
  if (options.mode === "checkout-branch") {
    return translator.t("locations.worktree.summary.existingBranch", { branch: options.branch });
  }
  if (options.mode === "checkout-pr") {
    return translator.t("locations.worktree.summary.pullRequest", {
      number: String(options.prNumber),
    });
  }
  const { branchName, baseBranch } = options;
  if (!branchName) {
    return translator.t("locations.worktree.summary.newBranchFrom", { base: baseBranch ?? "" });
  }
  return baseBranch
    ? translator.t("locations.worktree.summary.branchFrom", {
        branch: branchName,
        base: baseBranch,
      })
    : branchName;
}

export function describeWorktreeChoice(
  options: NewWorktreeOptions,
  translator: Translator = i18n(),
): string {
  if (options.mode === "checkout-branch") return options.branch;
  if (options.mode === "checkout-pr") {
    return translator.t("locations.worktree.choice.pr", { number: String(options.prNumber) });
  }
  if (options.branchName) return options.branchName;
  return options.baseBranch
    ? translator.t("locations.worktree.fromBase", { base: options.baseBranch })
    : "";
}

export function isCustomWorktree(
  options: NewWorktreeOptions | null,
  defaultBase: string | null,
): boolean {
  if (!options) return false;
  if (options.mode !== "branch-off") return true;
  return Boolean(options.branchName || (options.baseBranch && options.baseBranch !== defaultBase));
}
