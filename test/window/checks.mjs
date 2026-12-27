// The checks of one window script: each says what it saw, and one that failed doesn't stop the rest.
const rows = [];

export function check(what, ok, seen) {
  rows.push({ what, ok: ok === true, seen });
}

/** Prints them all and ends the script. */
export function report(title) {
  for (const { what, ok, seen } of rows) {
    console.log(`${ok ? "pass" : "FAIL"}  ${what}${ok && seen === undefined ? "" : `\n        seen: ${JSON.stringify(seen)}`}`);
  }
  const good = rows.filter(({ ok }) => ok).length;
  console.log(`\n${good} of ${rows.length} pass: ${title}`);
  process.exit(good === rows.length ? 0 : 1);
}
