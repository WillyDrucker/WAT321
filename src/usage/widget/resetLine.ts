const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When a limit starts over: "Resets Thu (4d 1hr)", and on its last day "Resets 1:30AM (3hr 30min)". */
export function resetLine(resetsAt: number): string {
  const left = resetsAt - Date.now();
  if (left <= 0) return "Resets now";
  const at = new Date(resetsAt);
  const [days, hours, minutes] = [left / DAY, (left % DAY) / HOUR, (left % HOUR) / MINUTE].map(Math.floor);
  if (days > 0) return `Resets ${WEEKDAYS[at.getDay()]} (${days}d ${hours}hr)`;
  return `Resets ${clock(at)} (${hours > 0 ? `${hours}hr ` : ""}${minutes}min)`;
}

function clock(at: Date): string {
  const hours = at.getHours();
  return `${hours % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")}${hours < 12 ? "AM" : "PM"}`;
}
