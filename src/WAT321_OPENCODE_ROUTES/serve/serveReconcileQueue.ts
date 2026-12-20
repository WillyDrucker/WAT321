/**
 * Runs the managed server's reconciles one at a time. Inputs that come
 * in during a run wait, and only the newest of them runs next. Each
 * caller resolves once a run that started with its inputs, or newer
 * ones, has settled, so an awaited reconcile has taken effect.
 */

interface ServeReconcileQueue<T> {
  submit(inputs: T): Promise<void>;
  /** Drop the inputs still waiting. Their callers resolve at once. */
  dropWaiting(): void;
  isRunning(): boolean;
}

interface Waiting<T> {
  inputs: T;
  settled: Promise<void>;
  resolve(): void;
}

/** `run` must not reject. */
export function createServeReconcileQueue<T>(
  run: (inputs: T) => Promise<void>
): ServeReconcileQueue<T> {
  let running = false;
  let waiting: Waiting<T> | null = null;

  const start = (inputs: T): Promise<void> => {
    running = true;
    return run(inputs).finally(() => {
      running = false;
      const next = waiting;
      waiting = null;
      if (next !== null) void start(next.inputs).then(next.resolve);
    });
  };

  return {
    submit(inputs: T): Promise<void> {
      if (!running) return start(inputs);
      if (waiting !== null) {
        waiting.inputs = inputs;
        return waiting.settled;
      }
      let resolve: () => void = () => {};
      const settled = new Promise<void>((r) => {
        resolve = r;
      });
      waiting = { inputs, settled, resolve };
      return settled;
    },
    dropWaiting(): void {
      waiting?.resolve();
      waiting = null;
    },
    isRunning: () => running,
  };
}
