import { EventHub } from "./eventHub";
import { ProviderRegistry } from "./providerRegistry";

/** What a provider gets handed when it starts. */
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
