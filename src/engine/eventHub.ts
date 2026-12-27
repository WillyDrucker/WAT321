import type * as vscode from "vscode";
import type { ProviderKey } from "./contracts";
import type {
  BridgePhase,
  BridgeStage,
} from "./bridgeTypes";

/**
 * Tells every part of this window what happened, without them knowing each other. Nothing is kept, so who
 * subscribes later has missed it.
 */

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
    /** As `sessionIdFromPath` spells it. Windows agree by it on which of them shows the toast. */
    sessionId: string;
    /** When the turn ended by its transcript, so every window that sees it means the same moment. */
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
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler);
    return {
      dispose: () => {
        set?.delete(handler);
        if (set?.size === 0) this.handlers.delete(event);
      },
    };
  }

  /** A handler that throws is passed over, so the others still hear it. */
  emit<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const handler of set) {
      try {
        (handler as Handler<AppEvents[K]>)(payload);
      } catch {
        // passed over
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}
