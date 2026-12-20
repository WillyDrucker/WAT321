/**
 * The state every polling service reports and the listener it is given.
 * Only the success payload is the provider's own. The types live in the
 * engine so an engine consumer can subscribe without importing the
 * shared tier.
 */
export type ServiceState<TData> =
  | { status: "loading" }
  | { status: "not-connected" }
  | { status: "no-auth" }
  | { status: "token-expired"; message: string }
  | {
      status: "rate-limited";
      retryAfterMs: number;
      rateLimitedAt: number;
      /** The reason from the server's 429 body, shown as an extra
       * tooltip line. Absent when the body was empty or unreadable. */
      serverMessage?: string;
      /** True when the park began with no recent session activity.
       * Anthropic's usage endpoint answers 429 to a cold poll on an
       * account with no recent use, which is not a real limit. Fixed at
       * park time, so a user who hits a real limit and then idles does
       * not flip to the friendly skin. */
      isColdStart?: boolean;
    }
  | { status: "offline"; message: string }
  | { status: "error"; message: string }
  | { status: "ok"; data: TData; fetchedAt: number };

export type StateListener<TState> = (state: TState) => void;
