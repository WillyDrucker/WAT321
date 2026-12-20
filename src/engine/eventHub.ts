import type * as vscode from "vscode";
import type { ProviderKey } from "./contracts";
import type {
  BridgePhase,
  BridgeStage,
} from "./bridgeTypes";

/**
 * Typed event hub for one window. A tool emits, any consumer subscribes,
 * and nothing is kept between emissions. `AppEvents` ties each event
 * name to its payload, so a handler receives exactly that type.
 */

/** Every event the hub carries. Provider lifecycle events feed the
 * health command. Bridge and inbox events refresh the status bar the
 * moment something changes, so no widget polls for them. */
export interface AppEvents {
  "provider.activated": { provider: ProviderKey };
  "provider.deactivated": { provider: ProviderKey };
  "provider.connected": { provider: ProviderKey };
  "provider.disconnected": { provider: ProviderKey };
  "session.responseComplete": {
    provider: ProviderKey;
    displayName: string;
    label: string;
    sessionTitle: string;
    responsePreview: string;
    /** The session's UUID as `sessionIdFromPath` spells it, on every
     * path that emits. The toast notifier's cross-window dedup scopes
     * its tag claims by it. */
    sessionId: string;
    /** The completion's own time, read off the transcript: the entry
     * that completed the turn where there is one. Every window that
     * sees the same completion lands in the same dedup bucket. */
    completionMs: number;
  };
  "engine.reset": Record<string, never>;
  "bridge.phaseChanged": {
    from: BridgePhase;
    to: BridgePhase;
    workspacePath: string | null;
  };
  "bridge.stageChanged": {
    from: BridgeStage | null;
    to: BridgeStage | null;
    workspacePath: string | null;
  };
  "inbox.countChanged": {
    from: number;
    to: number;
    workspacePath: string | null;
  };
}

type Handler<T> = (payload: T) => void;

export class EventHub {
  private handlers = new Map<string, Set<Handler<never>>>();

  on<K extends keyof AppEvents>(
    event: K,
    handler: Handler<AppEvents[K]>
  ): vscode.Disposable {
    let set = this.handlers.get(event as string);
    if (!set) {
      set = new Set();
      this.handlers.set(event as string, set);
    }
    set.add(handler as Handler<never>);
    return {
      dispose: () => {
        set?.delete(handler as Handler<never>);
        if (set?.size === 0) this.handlers.delete(event as string);
      },
    };
  }

  /** A handler that throws is skipped, so one subscriber cannot break
   * another. */
  emit<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): void {
    const set = this.handlers.get(event as string);
    if (!set) return;
    for (const handler of set) {
      try {
        (handler as Handler<AppEvents[K]>)(payload);
      } catch {
        // skipped, see above
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}
