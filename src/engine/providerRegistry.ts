import type {
  ProviderDescriptor,
  ProviderGroup,
  ProviderKey,
} from "./contracts";

/** Which providers there are, and which run. */

type ActivateFn = () => ProviderGroup;

interface RegisteredProvider {
  descriptor: ProviderDescriptor;
  activate: ActivateFn;
  group: ProviderGroup | null;
}

export class ProviderRegistry {
  private providers = new Map<ProviderKey, RegisteredProvider>();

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

  /** Null for one that isn't registered. One that runs already stays as it is. */
  activate(key: ProviderKey): ProviderGroup | null {
    const entry = this.providers.get(key);
    if (!entry || entry.group) return entry?.group ?? null;
    entry.group = entry.activate();
    return entry.group;
  }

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
