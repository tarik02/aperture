// Picks elements for whoever watches the page: the one under the pointer is marked, and a
// press on it tells of it instead of reaching the page.
//
// Listening starts with the document, before any script of the page's own, so that a press
// that picks is kept from listeners the page has on its window too.
(() => {
  if (globalThis.aperturePick) return;
  const HOVERED = "rgb(37 99 235)";
  const PICKED = "rgb(217 70 239)";
  const TEXT_MOST = 1000;
  const NAME_MOST = 200;
  let picking = false;
  // While the page is pictured nothing is marked, so that the picture is of the page alone.
  let hidden = false;
  let hovered;
  let unmarkHovered;
  /** What is picked in this document, by its element. */
  const picked = new Map();

  /**
   * Marks an element with a style of its own, as a paused animation: it moves, scrolls and
   * is clipped exactly as the element is, in whatever tree it stands, and neither the
   * document nor its style sheets are changed.
   */
  const mark = (element, color) => {
    const tint = `inset 0 0 0 9999px ${color.replace(")", " / 0.12)")}`;
    const held = { duration: 1, fill: "both" };
    const marks = [
      element.animate(
        { outline: [`2px solid ${color}`, `2px solid ${color}`], outlineOffset: ["-2px", "-2px"] },
        held,
      ),
      element.animate({ boxShadow: [tint, tint] }, { ...held, composite: "add" }),
    ];
    for (const one of marks) one.pause();
    return () => {
      for (const one of marks) one.cancel();
    };
  };

  const unhover = () => {
    unmarkHovered?.();
    unmarkHovered = undefined;
    hovered = undefined;
  };
  const hover = (element) => {
    if (element === hovered) return;
    unhover();
    if (hidden || element === undefined) return;
    hovered = element;
    if (!picked.has(element)) unmarkHovered = mark(element, HOVERED);
  };

  /** What an event points at: a drawing as a whole, and otherwise the innermost element. */
  const pointed = (event) => {
    let element = event.composedPath().find((node) => node instanceof Element);
    while (element instanceof SVGElement && element.ownerSVGElement) element = element.ownerSVGElement;
    return element;
  };

  const only = (root, selector, element) => {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === element;
    } catch {
      return false;
    }
  };
  /** A CSS selector that finds the element alone within its document or shadow tree. */
  const selectorWithin = (root, element) => {
    const tag = CSS.escape(element.localName);
    if (element.id !== "" && only(root, `#${CSS.escape(element.id)}`, element)) {
      return `#${CSS.escape(element.id)}`;
    }
    for (const name of ["data-testid", "data-test", "data-test-id", "name", "aria-label"]) {
      const value = element.getAttribute(name);
      const selector = `${tag}[${name}="${CSS.escape(value ?? "")}"]`;
      if (value && value.length <= NAME_MOST && only(root, selector, element)) return selector;
    }
    if (only(root, tag, element)) return tag;
    const parent = element.parentElement;
    const alike = [...(element.parentNode?.children ?? [])].filter(
      (one) => one.localName === element.localName,
    );
    const step = alike.length > 1 ? `${tag}:nth-of-type(${alike.indexOf(element) + 1})` : tag;
    return parent === null ? step : `${selectorWithin(root, parent)} > ${step}`;
  };
  /** Shadow trees are gone through as automation's selectors do it, by a descendant. */
  const selectorOf = (element) => {
    const root = element.getRootNode();
    const own = selectorWithin(root, element);
    return root instanceof ShadowRoot ? `${selectorOf(root.host)} ${own}` : own;
  };

  const short = (text, most) => {
    const said = (text ?? "").replace(/\s+/gu, " ").trim();
    return said.length > most ? `${said.slice(0, most)}…` : said;
  };
  const nameOf = (element) =>
    short(
      element.getAttribute("aria-label") ||
        element.getAttribute("alt") ||
        element.getAttribute("title") ||
        element.getAttribute("placeholder") ||
        element.innerText,
      NAME_MOST,
    );

  const pick = (element, event) => {
    if (hidden) return;
    const before = picked.get(element);
    if (before !== undefined) {
      remove(before.id);
      aperturePicked(JSON.stringify({ removed: before.id }));
      return;
    }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const box = element.getBoundingClientRect();
    const said = {
      id,
      selector: selectorOf(element),
      tag: element.localName,
      name: nameOf(element),
      text: short(element.innerText, TEXT_MOST),
      html: short(element.cloneNode(false).outerHTML, TEXT_MOST),
      frame: window === top ? undefined : location.href,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      pressedX: event.clientX,
      pressedY: event.clientY,
    };
    picked.set(element, { id, unmark: undefined });
    hide();
    // Told once the page was drawn without its marks.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => aperturePicked(JSON.stringify({ element: said }))),
    );
  };

  const hide = () => {
    hidden = true;
    unhover();
    for (const one of picked.values()) {
      one.unmark?.();
      one.unmark = undefined;
    }
  };
  const show = () => {
    hidden = false;
    for (const [element, one] of picked) one.unmark ??= mark(element, PICKED);
  };
  const remove = (id) => {
    for (const [element, one] of picked) {
      if (one.id !== id) continue;
      one.unmark?.();
      picked.delete(element);
      if (element === hovered) unhover();
    }
  };
  const stop = () => {
    picking = false;
    hide();
    picked.clear();
    hidden = false;
  };

  const keep = (event) => {
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  };
  const listen = (kinds, heard, passive = false) => {
    for (const kind of kinds) {
      const listener = (event) => {
        if (picking && event.isTrusted) heard(event);
      };
      addEventListener(kind, listener, { capture: true, passive });
    }
  };

  listen(["pointermove", "pointerover"], (event) => {
    event.stopImmediatePropagation();
    const element = pointed(event);
    // What a frame shows is marked by the frame.
    const frame = element?.matches("iframe, frame") && event.type === "pointerover";
    hover(event.pointerType === "touch" || frame ? undefined : element);
  });
  listen(["pointerout"], (event) => {
    if (event.relatedTarget === null) unhover();
  });
  listen(["pointerdown"], (event) => {
    const element = pointed(event);
    keep(event);
    // A finger may be about to scroll: what it points at is picked once it tapped.
    if (event.pointerType !== "touch" && event.button === 0 && element) pick(element, event);
  });
  listen(["click"], (event) => {
    const element = pointed(event);
    keep(event);
    if (event.pointerType === "touch" && element) pick(element, event);
  });
  listen(
    ["pointerup", "mousedown", "mouseup", "auxclick", "dblclick", "contextmenu", "dragstart"],
    keep,
  );
  // Passive, as a listener that is not would hold up every scroll by touch.
  listen(["touchstart", "touchend"], (event) => event.stopImmediatePropagation(), true);
  listen(["keydown"], (event) => {
    if (event.key !== "Escape") return;
    keep(event);
    aperturePicked(JSON.stringify("ended"));
  });

  globalThis.aperturePick = {
    start: () => {
      picking = true;
    },
    stop,
    show,
    remove,
  };
})();
