import type {
  ConnectOptions,
  PictureWay,
  Session,
  WorkbenchFeatures,
} from "@aperture-browser/session-client";
import { runWorkbench, type WorkbenchAppearance } from "@aperture-browser/session-ui";
import { Effect, Queue, Schema, Stream } from "effect";
import styles from "./styles.css?inline";

const documentRules = /@property[^{]*\{[^}]*\}/gu;
const installedDocuments = new WeakSet<Document>();

function installDocumentStyles(document: Document) {
  if (installedDocuments.has(document)) return;
  installedDocuments.add(document);
  const style = document.createElement("style");
  style.dataset.apertureSession = "";
  style.textContent = Array.from(styles.matchAll(documentRules), ([rule]) => rule).join("\n");
  document.head.append(style);
}

const hideable = {
  tabs: "tabs",
  navigation: "navigation",
  "address-bar": "addressBar",
  presence: "presence",
  menus: "menus",
  files: "files",
  recordings: "recordings",
  devtools: "devtools",
  "page-menu": "pageMenu",
  sound: "sound",
  clipboard: "clipboard",
  toaster: "toaster",
} as const satisfies Record<string, keyof WorkbenchFeatures>;

const isFeature = (name: string): name is keyof typeof hideable => Object.hasOwn(hideable, name);

function hiddenFeatures(value: string | null): WorkbenchFeatures {
  const hidden: { -readonly [K in keyof WorkbenchFeatures]: boolean } = {};
  for (const name of value?.split(/\s+/u) ?? []) {
    if (isFeature(name)) hidden[hideable[name]] = false;
  }
  return hidden;
}

const isTheme = Schema.is(Schema.Literals(["system", "light", "dark"]));
const isWay = (value: string | null): value is PictureWay =>
  value === "video" || value === "frames" || value === "tiles";

/** A session workbench that manages its own connection and presents native toolbar slots. */
export class ApertureSessionElement extends HTMLElement {
  static readonly observedAttributes = ["url", "token", "name", "pixels", "theme", "hide"];

  #outlet: HTMLDivElement | null = null;
  #session: Session | null = null;
  #features: WorkbenchFeatures = {};
  #stop: (() => void) | undefined;
  #listeners = new Set<(appearance: WorkbenchAppearance) => void>();

  get features(): WorkbenchFeatures {
    return this.#features;
  }

  set features(features: WorkbenchFeatures) {
    this.#features = features;
    this.#publishAppearance();
  }

  get session(): Session | null {
    return this.#session;
  }

  connectedCallback(): void {
    installDocumentStyles(this.ownerDocument);
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    const stylesheet = this.ownerDocument.createElement("style");
    stylesheet.textContent = styles;
    const outlet = this.ownerDocument.createElement("div");
    outlet.className = "mount";
    this.#outlet = outlet;
    shadow.replaceChildren(stylesheet, outlet);
    this.#connect();
  }

  disconnectedCallback(): void {
    this.#stop?.();
    this.#stop = undefined;
    this.#outlet = null;
    this.#heard(null);
  }

  attributeChangedCallback(name: string, before: string | null, after: string | null): void {
    if (before === after) return;
    if (name === "hide" || name === "theme") {
      this.#publishAppearance();
    } else {
      this.#connect();
    }
  }

  #appearance(): WorkbenchAppearance {
    const theme = this.getAttribute("theme");
    return {
      theme: isTheme(theme) ? theme : "system",
      features: { ...hiddenFeatures(this.getAttribute("hide")), ...this.#features },
    };
  }

  #publishAppearance(): void {
    const appearance = this.#appearance();
    for (const listener of this.#listeners) listener(appearance);
  }

  #heard(session: Session | null): void {
    if (this.#session === session) return;
    this.#session = session;
    this.dispatchEvent(new CustomEvent("aperture-session", { detail: session }));
  }

  #connect(): void {
    const outlet = this.#outlet;
    if (outlet === null) return;
    this.#stop?.();
    this.#stop = undefined;
    outlet.replaceChildren();
    this.#heard(null);
    const url = this.getAttribute("url");
    if (url === null) return;

    const pixels = this.getAttribute("pixels");
    const connection: ConnectOptions = {
      url,
      token: this.getAttribute("token") ?? undefined,
      name: this.getAttribute("name") ?? undefined,
      pixels: isWay(pixels) ? pixels : undefined,
    };
    const mount = this.ownerDocument.createElement("div");
    mount.className = "mount";
    outlet.append(mount);
    const appearanceChanges = Stream.callback<WorkbenchAppearance>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const heard = (value: WorkbenchAppearance) => {
            Queue.offerUnsafe(queue, value);
          };
          this.#listeners.add(heard);
          heard(this.#appearance());
          return heard;
        }),
        (heard) =>
          Effect.sync(() => {
            this.#listeners.delete(heard);
          }),
      ),
    );
    const running = Effect.runFork(
      runWorkbench(mount, connection, {
        ...this.#appearance(),
        fit: true,
        slots: true,
        appearanceChanges,
        onThemeChange: (theme) => this.setAttribute("theme", theme),
        onSession: (session) => {
          if (mount.isConnected && this.#outlet === outlet) this.#heard(session);
        },
      }),
    );
    this.#stop = () => running.interruptUnsafe();
  }
}

if (!customElements.get("aperture-session"))
  customElements.define("aperture-session", ApertureSessionElement);

declare global {
  interface HTMLElementTagNameMap {
    "aperture-session": ApertureSessionElement;
  }
}
