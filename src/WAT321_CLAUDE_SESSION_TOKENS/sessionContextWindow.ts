import { claudeReachesMillionOnVariant, resolveContextWindow } from "../engine/contracts";
import {
  millionContextDisabled,
  modelSettingSelectsMillionVariant,
} from "../shared/providers/claude/settings";

const MILLION = 1_000_000;
const STANDARD = 200_000;

/**
 * The context window a Claude session actually runs at. The transcript
 * names the model and never its window, so the model table answers
 * first and two cases need more. A model that reaches 1M only on its
 * `[1m]` variant runs at the standard window unless Claude Code's
 * `model` setting names the variant. A native 1M model runs at the
 * standard window when the user turned 1M off.
 *
 * Either way, a session that has held more than the standard window
 * can is proven to run at 1M. The proof sticks for the session, so a
 * compaction back under that window does not shrink the denominator.
 */
export class SessionContextWindow {
  private readonly provenMillion = new Set<string>();

  windowFor(sessionId: string, modelId: string, contextUsed: number): number {
    const modelWindow = resolveContextWindow(modelId);
    const held = modelWindow >= MILLION && millionContextDisabled();
    if (modelWindow >= MILLION && !held) return modelWindow;
    if (contextUsed > STANDARD) this.provenMillion.add(sessionId);
    if (this.provenMillion.has(sessionId)) return MILLION;
    if (held) return STANDARD;
    if (claudeReachesMillionOnVariant(modelId) && modelSettingSelectsMillionVariant()) {
      return MILLION;
    }
    return modelWindow;
  }

  reset(): void {
    this.provenMillion.clear();
  }
}
