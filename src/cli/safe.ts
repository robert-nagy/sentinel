import { ArchitectureError } from '../core/architecture.js';
import { BranchNameError } from '../core/branch-namer.js';
import { ConfigError } from '../core/config.js';
import { DesignError } from '../core/design.js';
import { ExitCode } from '../core/exit-codes.js';
import { GuardrailError } from '../core/guardrails.js';
import { IssueFormatError } from '../core/issue-format.js';
import { LearnError } from '../core/learnings.js';
import { WorktreeError } from '../core/git-worktree-manager.js';
import { MiningError } from '../core/mining.js';
import { PrdError } from '../core/prd-state.js';
import { TrackerError } from '../core/issue-tracker.js';
import { ProviderError } from '../core/provider-error.js';
import { ScaffoldError } from '../core/scaffold.js';
import { SetupError } from '../core/socratic-engine.js';
import { StateError } from '../core/state.js';
import type { CliDeps } from './deps.js';

/** Runs a command action, mapping expected domain errors to exit codes. */
export function guarded<Args extends unknown[]>(
  deps: CliDeps,
  action: (...args: Args) => Promise<void>,
): (...args: Args) => Promise<void> {
  return async (...args) => {
    try {
      await action(...args);
    } catch (error) {
      if (error instanceof TrackerError) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(error.kind === 'unavailable' ? ExitCode.Provider : ExitCode.Failure);
      } else if (error instanceof LearnError) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(
          error.kind === 'forbidden'
            ? ExitCode.Forbidden
            : error.kind === 'invalid'
              ? ExitCode.Refine
              : ExitCode.Failure,
        );
      } else if (error instanceof ArchitectureError) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(error.kind === 'invalid-file' ? ExitCode.Config : ExitCode.Failure);
      } else if (error instanceof ConfigError) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(ExitCode.Config);
      } else if (error instanceof ProviderError) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(ExitCode.Provider);
      } else if (
        error instanceof BranchNameError ||
        error instanceof StateError ||
        error instanceof PrdError ||
        error instanceof ScaffoldError ||
        error instanceof DesignError ||
        error instanceof MiningError ||
        error instanceof GuardrailError ||
        error instanceof IssueFormatError ||
        error instanceof SetupError ||
        error instanceof WorktreeError
      ) {
        deps.stderr(`sentinel: ${error.message}`);
        deps.setExitCode(ExitCode.Failure);
      } else {
        throw error;
      }
    }
  };
}
