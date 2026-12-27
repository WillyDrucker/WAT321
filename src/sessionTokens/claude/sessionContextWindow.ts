import {
  CLAUDE_MILLION_CONTEXT,
  CLAUDE_STANDARD_CONTEXT,
  claudeReachesMillionOnVariant,
  claudeRunsAtMillion,
} from "./models";
import {
  millionContextDisabled,
  modelSettingSelectsMillionVariant,
} from "./contextSettings";

/**
 * The context window a Claude session runs at. The transcript names the model and never its window, so
 * the model and Claude Code's settings answer. A session that held more than the standard window is
 * proven to run at 1M, and stays so after a compact, until its model or those settings change.
 */
export class SessionContextWindow {
  private readonly sessions = new Map<
    string,
    {
      /** The model and the settings the proof holds for. The standard and the 1M variant share one model
       * id, so the model alone won't do. */
      setup: string;
      proven: boolean;
      recordedAt: number | null;
      /** True while the newest record is from before the setup changed. It proves nothing about it. */
      recordIsOld: boolean;
    }
  >();

  /** `contextUsed` is what the newest usage record holds, and `recordedAt` when it was written. */
  windowFor(
    sessionId: string,
    modelId: string,
    contextUsed: number,
    recordedAt: number | null
  ): number {
    const disabled = millionContextDisabled();
    const variant = modelSettingSelectsMillionVariant();
    const setup = `${modelId} ${variant} ${disabled}`;
    let session = this.sessions.get(sessionId);
    const sameRecord = session?.recordedAt === recordedAt;
    if (session?.setup !== setup) {
      session = { setup, proven: false, recordedAt, recordIsOld: sameRecord };
      this.sessions.set(sessionId, session);
    } else if (!sameRecord) {
      session.recordedAt = recordedAt;
      session.recordIsOld = false;
    }
    if (contextUsed > CLAUDE_STANDARD_CONTEXT && !session.recordIsOld) session.proven = true;

    const reaches =
      session.proven ||
      (claudeRunsAtMillion(modelId) ? !disabled : variant && claudeReachesMillionOnVariant(modelId));
    return reaches ? CLAUDE_MILLION_CONTEXT : CLAUDE_STANDARD_CONTEXT;
  }

  reset(): void {
    this.sessions.clear();
  }
}
