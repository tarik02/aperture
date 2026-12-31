type All<Events> = { [Type in keyof Events]?: Set<(event: Events[Type]) => void> };

/** What the client uses of an `EventTarget`, which Hermes does not have. */
export class Listeners<Events extends object> {
  readonly #all: All<Events> = {};

  addEventListener<Type extends keyof Events>(
    type: Type,
    listener: (event: Events[Type]) => void,
    { signal }: { readonly signal?: AbortSignal } = {},
  ): void {
    if (signal?.aborted === true) {
      return;
    }
    const listeners = (this.#all[type] ??= new Set());
    listeners.add(listener);
    signal?.addEventListener("abort", () => listeners.delete(listener));
  }

  protected tell<Type extends keyof Events>(type: Type, event: Events[Type]): void {
    for (const listener of this.#all[type] ?? []) {
      listener(event);
    }
  }
}
