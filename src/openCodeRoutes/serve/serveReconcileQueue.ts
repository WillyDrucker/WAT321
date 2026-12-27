interface ServeReconcileQueue<T> {
  /** Resolves once a run with these inputs, or with newer ones, is through. */
  submit(inputs: T): Promise<void>;
  /** Forgets the inputs that wait. Whoever submitted them hears of it at once. */
  dropWaiting(): void;
  isRunning(): boolean;
}

interface Waiting<T> {
  inputs: T;
  settled: Promise<void>;
  resolve: () => void;
}

/** Runs one at a time. Of the inputs that come meanwhile only the newest get a run. `run` must not reject. */
export function createServeReconcileQueue<T>(run: (inputs: T) => Promise<void>): ServeReconcileQueue<T> {
  let isRunning = false;
  let waiting: Waiting<T> | null = null;

  const start = (inputs: T): Promise<void> => {
    isRunning = true;
    return run(inputs).finally(() => {
      isRunning = false;
      const next = waiting;
      waiting = null;
      if (next !== null) void start(next.inputs).then(next.resolve);
    });
  };

  return {
    submit(inputs) {
      if (!isRunning) return start(inputs);
      if (waiting !== null) {
        waiting.inputs = inputs;
        return waiting.settled;
      }
      let resolve = (): void => undefined;
      const settled = new Promise<void>((done) => (resolve = done));
      waiting = { inputs, settled, resolve };
      return settled;
    },
    dropWaiting() {
      waiting?.resolve();
      waiting = null;
    },
    isRunning: () => isRunning,
  };
}
