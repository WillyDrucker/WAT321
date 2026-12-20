import type {
  ProviderDescriptor,
  ProviderGroup,
  ProviderKey,
} from "./contracts";

/**
 * Which providers are registered and which are running. The registry
 * owns that state only: a provider's services and widgets are built by
 * its activation function and handed over as a `ProviderGroup`.
 */

type ActivateFn = () => ProviderGroup;

interface RegisteredProvider {
  descriptor: ProviderDescriptor;
  activate: ActivateFn;
  group: ProviderGroup | null;
}

export class ProviderRegistry {
  private providers = new Map<ProviderKey, RegisteredProvider>();

  /** Registering does not activate. */
  register(descriptor: ProviderDescriptor, activate: ActivateFn): void {
    if (this.providers.has(descriptor.key)) {
      throw new Error(`[WAT321] Provider "${descriptor.key}" is already registered`);
    }
    this.providers.set(descriptor.key, {
      descriptor,
      activate,
      group: null,
    });
  }

  /** A no-op for a provider that is already active or not registered. */
  activate(key: ProviderKey): ProviderGroup | null {
    const entry = this.providers.get(key);
    if (!entry || entry.group) return entry?.group ?? null;
    entry.group = entry.activate();
    return entry.group;
  }

  /** Disposes everything the provider's group holds. */
  deactivate(key: ProviderKey): void {
    const entry = this.providers.get(key);
    if (!entry?.group) return;
    for (const d of entry.group.disposables) d.dispose();
    entry.group = null;
  }

  isActive(key: ProviderKey): boolean {
    return (this.providers.get(key)?.group ?? null) !== null;
  }

  getGroup(key: ProviderKey): ProviderGroup | null {
    return this.providers.get(key)?.group ?? null;
  }

  /** Counts activated groups. The display mode reads the connected
   * count instead, which leaves out a provider whose CLI is missing. */
  activeCount(): number {
    let count = 0;
    for (const entry of this.providers.values()) {
      if (entry.group) count++;
    }
    return count;
  }

  rebroadcastAll(): void {
    for (const entry of this.providers.values()) {
      if (!entry.group) continue;
      entry.group.usageService.rebroadcast();
      entry.group.tokenService.rebroadcast();
    }
  }

  resetAllKickstartEscalation(): void {
    for (const entry of this.providers.values()) {
      entry.group?.usageService.resetKickstartEscalation();
    }
  }

  /** Reset WAT321 calls this so the widgets blank at once. */
  resetAllTokenServices(): void {
    for (const entry of this.providers.values()) {
      entry.group?.tokenService.reset();
    }
  }

  disposeAll(): void {
    for (const key of this.providers.keys()) {
      this.deactivate(key);
    }
  }

  getDescriptor(key: ProviderKey): ProviderDescriptor | undefined {
    return this.providers.get(key)?.descriptor;
  }

  keys(): IterableIterator<ProviderKey> {
    return this.providers.keys();
  }
}
