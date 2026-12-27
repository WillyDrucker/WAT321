/** A session's file is watched, so what's written shows at once. A look finds what the watcher missed, and
 * keeps the speed moving during a turn. */
export const LOOK_EVERY_MS = 3_000;

/** How often another session is searched for, whether a watcher saw one or not. */
export const SEARCH_EVERY_MS = 51_000;
