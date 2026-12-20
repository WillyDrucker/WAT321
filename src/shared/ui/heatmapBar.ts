import { SQUARE_BLACK, SQUARE_RED, SQUARE_YELLOW, type HeatmapBand } from "./heatmapPalette";

/**
 * The two heatmap bars every provider draws. A used bar grows left to
 * right and colors cell by cell, so a warning reads as an accent and
 * never as a wall. A remaining bar drains right to left and colors its
 * whole fill by band, because a draining fill is only a few cells by
 * the time a gate hits. Both gate at the same used percentages.
 */

/** Where a provider's bars change color, on the used scale, and the
 * cell they are drawn in below the first gate. */
export interface HeatmapGates {
  yellowUsedPct: number;
  redUsedPct: number;
  baseCell: string;
}

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

/** The band a used percentage falls in. */
export function heatmapBand(usedPct: number, gates: HeatmapGates): HeatmapBand {
  if (usedPct >= gates.redUsedPct) return "critical";
  if (usedPct >= gates.yellowUsedPct) return "warning";
  return "healthy";
}

/** A used-direction bar. Cells from a gate's position up to the fill
 * take the gate's color and the cells below keep the base. A gate's
 * position is the fill count at its own percent, so a 10-wide and a
 * 5-wide bar both change color on a natural cell edge. At 100 percent
 * every cell is red, and a nearly empty bar is honest: barely used. */
export function buildUsedHeatmapBar(
  usedPct: number,
  width: number,
  gates: HeatmapGates
): string {
  const used = clampPct(usedPct);
  if (used >= 100) return SQUARE_RED.repeat(width);

  const band = heatmapBand(used, gates);
  const filled = Math.round((used / 100) * width);
  const firstYellowCell = Math.round((gates.yellowUsedPct / 100) * width);
  const firstRedCell = Math.round((gates.redUsedPct / 100) * width);

  let bar = "";
  for (let cell = 1; cell <= width; cell++) {
    if (cell > filled) bar += SQUARE_BLACK;
    else if (band === "critical" && cell >= firstRedCell) bar += SQUARE_RED;
    else if (band === "warning" && cell >= firstYellowCell) bar += SQUARE_YELLOW;
    else bar += gates.baseCell;
  }
  return bar;
}

/** A remaining-direction bar: the whole fill in the band's color. In
 * the red band at least one cell stays lit, since a fill rounded away
 * would read as no data and not as almost gone. With nothing left the
 * bar is empty. */
export function buildRemainingHeatmapBar(
  usedPct: number,
  width: number,
  gates: HeatmapGates
): string {
  const used = clampPct(usedPct);
  const remainingPct = 100 - used;
  if (remainingPct <= 0) return SQUARE_BLACK.repeat(width);

  const band = heatmapBand(used, gates);
  const fillCell =
    band === "critical" ? SQUARE_RED : band === "warning" ? SQUARE_YELLOW : gates.baseCell;
  let filled = Math.round((remainingPct / 100) * width);
  if (band === "critical" && filled < 1) filled = 1;
  filled = Math.min(filled, width);
  return fillCell.repeat(filled) + SQUARE_BLACK.repeat(width - filled);
}
