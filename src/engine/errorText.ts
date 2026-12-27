/** What an error says. Anything can be thrown, also what isn't an `Error`. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
