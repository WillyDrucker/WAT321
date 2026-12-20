import { EventHub } from "./eventHub";
import { ProviderRegistry } from "./providerRegistry";

/**
 * The engine subsystems a tool's activation receives, so no tool reaches
 * for a singleton. Created once at activate. The bridge's coordinators
 * are not here: the Epic Handshake tier builds them when it activates.
 */
export interface EngineContext {
  providers: ProviderRegistry;
  events: EventHub;
}

export function createEngineContext(): EngineContext {
  return {
    providers: new ProviderRegistry(),
    events: new EventHub(),
  };
}
