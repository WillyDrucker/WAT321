/** Remaining percent as the widget shows it. Constraint: Codex's stats
 * endpoint never reports under 1 percent used, even on a window that
 * just reset, so 1 or less reads as a full window. Above that the used
 * percent is floored, which keeps the remainder a whole number. */
export function getRemainingPct(usedPct: number): number {
  const clamped = Math.max(0, Math.min(100, usedPct));
  if (clamped <= 1) return 100;
  return Math.max(0, 100 - Math.floor(clamped));
}

/** The tooltip's plan label for the plan Codex reports. An id outside the
 * table shows as recorded. */
export function formatPlanLabel(planType: string): string {
  const labels: Record<string, string> = {
    free: "Free",
    go: "Go",
    plus: "Plus",
    pro: "Pro",
    team: "Team",
    business: "Business",
    enterprise: "Enterprise",
    edu: "Edu",
    education: "Education",
  };
  return labels[planType] ?? planType;
}
