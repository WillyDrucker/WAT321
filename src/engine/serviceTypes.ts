/** What a service that asks for usage can say. Only the numbers in `ok` are a provider's own. */
export type ServiceState<TData> =
  | { status: "loading" }
  | { status: "not-connected" }
  | { status: "no-auth" }
  | { status: "token-expired"; message: string }
  | {
      status: "rate-limited";
      retryAfterMs: number;
      rateLimitedAt: number;
      /** The server's own words, if it sent any. */
      serverMessage?: string;
      /** True when no session had written for a while. Anthropic turns away the first question of an account
       * that was idle, and that's no limit anybody reached. Set when the wait begins, so it doesn't change
       * once the user goes idle during a real one. */
      isColdStart?: boolean;
    }
  | { status: "offline"; message: string }
  | { status: "error"; message: string }
  | { status: "ok"; data: TData; fetchedAt: number };

export type StateListener<TState> = (state: TState) => void;
