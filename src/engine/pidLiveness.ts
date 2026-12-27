/** Signal 0 is never sent, it only asks. EPERM is a yes too: the process is there and belongs to somebody
 * else. */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
