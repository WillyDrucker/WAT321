import {
  CLAUDE_MILLION_CONTEXT,
  CLAUDE_STANDARD_CONTEXT,
  claudeReachesMillionOnVariant,
  claudeRunsAtMillion,
} from "../shared/providers/claude/models";
import {
  millionContextDisabled,
  modelSettingSelectsMillionVariant,
} from "../shared/providers/claude/settings";

/**
 * The context window a Claude session runs at. The transcript names
 * the model and never its window, so the model table answers first. A
 * model that reaches 1M only on its `[1m]` variant runs at the standard
 * window unless Claude Code's `model` setting names the variant, and a
 * native 1M model does when the user turned 1M off. Either way, a
 * session that has held more than the standard window is proven to run
 * at 1M, and stays so after a compact brings it back under, for as long
 * as its model and the variant setting stay what they were.
 */
export class SessionContextWindow {
  /** Per session, the model and variant setting its 1M proof holds for.
   * Constraint: the standard and 1M variants share one transcript model
   * id, so the setting is part of the proof. */
  private readonly provenMillion = new Map<string, { modelId: string; variant: boolean }>();

  windowFor(sessionId: string, modelId: string, contextUsed: number): number {
    const native = claudeRunsAtMillion(modelId);
    if (native && !millionContextDisabled()) return CLAUDE_MILLION_CONTEXT;
    const variant = modelSettingSelectsMillionVariant();
    const proof = this.provenMillion.get(sessionId);
    if (proof !== undefined && (proof.modelId !== modelId || proof.variant !== variant)) {
      this.provenMillion.delete(sessionId);
    }
    if (contextUsed > CLAUDE_STANDARD_CONTEXT) this.provenMillion.set(sessionId, { modelId, variant });
    if (this.provenMillion.has(sessionId)) return CLAUDE_MILLION_CONTEXT;
    // A native 1M model reaches here only with 1M turned off.
    if (native) return CLAUDE_STANDARD_CONTEXT;
    if (claudeReachesMillionOnVariant(modelId) && variant) return CLAUDE_MILLION_CONTEXT;
    return CLAUDE_STANDARD_CONTEXT;
  }

  reset(): void {
    this.provenMillion.clear();
  }
}
