/** A minimal reactive core: signals, derived signals and effects with automatic dependency tracking. */

interface Runner {
  run(): void;
  sources: Set<Set<Runner>>;
}

let active: Runner | null = null;
let depth = 0;
const queue = new Set<Runner>();

function flush(): void {
  if (depth > 0) return;
  depth++;
  try {
    for (const runner of queue) {
      queue.delete(runner);
      runner.run();
    }
  } finally {
    depth--;
  }
}

export interface ReadonlySignal<T> {
  /** Read and subscribe the running effect. */
  readonly value: T;
  /** Read without subscribing. */
  peek(): T;
}

export class Signal<T> implements ReadonlySignal<T> {
  #value: T;
  readonly #observers = new Set<Runner>();

  constructor(value: T) {
    this.#value = value;
  }

  get value(): T {
    if (active) {
      this.#observers.add(active);
      active.sources.add(this.#observers);
    }
    return this.#value;
  }

  set value(next: T) {
    if (Object.is(next, this.#value)) return;
    this.#value = next;
    for (const observer of this.#observers) queue.add(observer);
    flush();
  }

  peek(): T {
    return this.#value;
  }
}

export function signal<T>(value: T): Signal<T> {
  return new Signal(value);
}

/** Runs `fn` now and again whenever a signal it read changes. Returns a stop function. */
export function effect(fn: () => void): () => void {
  const runner: Runner = {
    sources: new Set(),
    run() {
      stop();
      const previous = active;
      active = runner;
      try {
        fn();
      } finally {
        active = previous;
      }
    },
  };
  function stop(): void {
    for (const observers of runner.sources) observers.delete(runner);
    runner.sources.clear();
    queue.delete(runner);
  }
  runner.run();
  return stop;
}

export function computed<T>(fn: () => T): ReadonlySignal<T> {
  const result = new Signal<T>(undefined as T);
  effect(() => {
    result.value = fn();
  });
  return result;
}

/** Applies several writes before any effect runs. */
export function batch(fn: () => void): void {
  depth++;
  try {
    fn();
  } finally {
    depth--;
    flush();
  }
}
