/**
 * The reset line of a usage window, the same for both providers:
 * "Resets 1:30AM (3hr 30min)" for a short window, and "Resets in Thu
 * (4d 1hr)" for a long one, which counts minutes in its last hour.
 * Callers pass the reset time in epoch milliseconds.
 */

const DAY_ABBREVIATIONS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A short window's reset: the clock time and a countdown. */
export function formatFiveHourReset(resetAtMs: number): string {
  const remainingMs = resetAtMs - Date.now();
  if (remainingMs <= 0) return "Resets now";

  const resetDate = new Date(resetAtMs);
  const hours = resetDate.getHours();
  const minutes = resetDate.getMinutes().toString().padStart(2, "0");
  const clock = `${hours % 12 || 12}:${minutes}${hours >= 12 ? "PM" : "AM"}`;

  const hrs = Math.floor(remainingMs / 3_600_000);
  const mins = Math.floor((remainingMs % 3_600_000) / 60_000);
  const countdown = hrs > 0 ? `${hrs}hr ${mins}min` : `${mins}min`;
  return `Resets ${clock} (${countdown})`;
}

/** A long window's reset: the weekday and a countdown. */
export function formatWeeklyReset(resetAtMs: number): string {
  const remainingMs = resetAtMs - Date.now();
  if (remainingMs <= 0) return "Resets now";

  const dayName = DAY_ABBREVIATIONS[new Date(resetAtMs).getDay()];
  const totalHrs = Math.floor(remainingMs / 3_600_000);
  const d = Math.floor(totalHrs / 24);
  const h = totalHrs % 24;
  // The last hour counts minutes, where whole hours would read "0hr"
  // with the reset still minutes away.
  const countdown =
    d > 0 ? `${d}d ${h}hr` : h > 0 ? `${h}hr` : `${Math.floor(remainingMs / 60_000)}min`;
  return `Resets in ${dayName} (${countdown})`;
}
