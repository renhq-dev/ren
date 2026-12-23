import type { CreateRenWorktreeInput, CreateRenWorktreeResult } from "../ren-worktree-service.js";
import { toWireError, type WireError } from "../wire-error.js";

type CreateRenWorktreeWorkflow<Result extends CreateRenWorktreeResult> = (
  input: CreateRenWorktreeInput,
) => Promise<Result>;

export interface CreateRenWorktreeCommandDependencies<
  Result extends CreateRenWorktreeResult = CreateRenWorktreeResult,
> {
  renHome?: string;
  worktreesRoot?: string;
  createRenWorktreeWorkflow?: CreateRenWorktreeWorkflow<Result>;
}

export type CreateRenWorktreeCommandInput = Omit<CreateRenWorktreeInput, "renHome"> & {
  renHome?: string;
  worktreesRoot?: string;
};

export type CreateRenWorktreeCommandResult<Result extends CreateRenWorktreeResult> =
  | {
      ok: true;
      createdWorktree: Result;
    }
  | {
      ok: false;
      error: WireError;
      cause: unknown;
    };

export async function createRenWorktreeCommand<Result extends CreateRenWorktreeResult>(
  dependencies: CreateRenWorktreeCommandDependencies<Result>,
  input: CreateRenWorktreeCommandInput,
): Promise<CreateRenWorktreeCommandResult<Result>> {
  try {
    if (!dependencies.createRenWorktreeWorkflow) {
      throw new Error("ren worktree service is not configured");
    }

    const createdWorktree = await dependencies.createRenWorktreeWorkflow({
      ...input,

      renHome: input.renHome ?? dependencies.renHome,
      worktreesRoot: input.worktreesRoot ?? dependencies.worktreesRoot,
    });
    return { ok: true, createdWorktree };
  } catch (error) {
    return {
      ok: false,
      error: toWireError(error),
      cause: error,
    };
  }
}
