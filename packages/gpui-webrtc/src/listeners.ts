type Listener<Event> = (event: Event) => void;

/** As much of `EventTarget` as a connection needs, with the types of its events. */
export class Listeners<Events extends object> {
  readonly #listeners = new Map<keyof Events, Set<Listener<never>>>();

  addEventListener<Type extends keyof Events>(type: Type, listener: Listener<Events[Type]>) {
    const heard = this.#listeners.get(type) ?? new Set();
    heard.add(listener);
    this.#listeners.set(type, heard);
  }

  removeEventListener<Type extends keyof Events>(type: Type, listener: Listener<Events[Type]>) {
    this.#listeners.get(type)?.delete(listener);
  }

  protected tell<Type extends keyof Events>(type: Type, event: Events[Type]) {
    for (const listener of this.#listeners.get(type) ?? []) {
      (listener as Listener<Events[Type]>)(event);
    }
  }
}
