import type { ProviderKey } from "../../engine/contracts";

/** A provider's name and colors, for all its usage items. */
export interface UsageBrand {
  key: ProviderKey;
  name: string;
  icon: string;
  /** The cell of a bar made of emoji, and the color of the one a tooltip draws. */
  square: string;
  barColor: string;
  /** How much has to be used for a bar to warn. */
  yellowFromPct: number;
  redFromPct: number;
}
