import * as UrlPath from "@aperture-browser/shared/url-path";
export interface Address {
  /** The session's base, e.g. `http://host:7900/` or `http://host:7900/sessions/<id>`. */
  readonly url: string;
  readonly token?: string | undefined;
  /** The operator's display name. */
  readonly name?: string | undefined;
}

const based = (address: Address, path: string) => {
  const origin: string | undefined = globalThis.location?.href;
  const base = new URL(address.url, origin);
  base.pathname = `${base.pathname.replace(/\/+$/u, "")}${path}`;
  return base;
};

/** A route below the session's base, for a request that carries the token in a header. */
export const route = (address: Address, path: string) => based(address, path).toString();

/**
 * A route below the session's base that carries the token itself, for what cannot send a
 * header: a link, a picture, the session socket.
 */
export const authenticated = (address: Address, path: string) => {
  const url = based(address, path);
  if (address.token !== undefined) {
    url.searchParams.set("token", address.token);
  }
  return url;
};

export const socketUrl = (address: Address) => {
  const url = authenticated(address, "/ws");
  if (address.name !== undefined && address.name !== "") {
    url.searchParams.set("name", address.name);
  }
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
};

export const fileUrl = (address: Address, path: string) =>
  authenticated(
    address,
    UrlPath.make`/files/${UrlPath.segments(path.replace(/^\/+/u, ""))}`,
  ).toString();

export const screenshotUrl = (address: Address, tab: number, width?: number) => {
  const url = authenticated(address, UrlPath.make`/targets/${tab}/screenshot.png`);
  if (width !== undefined) {
    url.searchParams.set("width", String(Math.round(width)));
  }
  return url.toString();
};

/** The tab as it looks now, small: for a list of the tabs. */
export const previewUrl = (address: Address, tab: number) =>
  authenticated(address, UrlPath.make`/targets/${tab}/preview.png`).toString();

/**
 * The icon of the tab's page, fetched by the session. `site` is what the page is of: the
 * icon is kept by its address here, and another site's is another address.
 */
export const faviconUrl = (address: Address, tab: number, site: string) => {
  const url = authenticated(address, UrlPath.make`/targets/${tab}/favicon`);
  url.searchParams.set("of", site);
  return url.toString();
};

export const headers = (address: Address): Record<string, string> =>
  address.token === undefined ? {} : { Authorization: `Bearer ${address.token}` };

/** The browser's bundled DevTools, connected to one target through this session. */
export const devtoolsUrl = (address: Address, target: string) => {
  const frame = authenticated(address, "/devtools/frontend/devtools_app.html");
  const socket = authenticated(address, UrlPath.make`/devtools/page/${target}`);
  frame.searchParams.set(
    socket.protocol === "https:" ? "wss" : "ws",
    `${socket.host}${socket.pathname}${socket.search}`,
  );
  return frame.toString();
};

/** What is typed into an address field as a URL: an address as it is, anything else a search. */
export function addressOf(value: string): string {
  if (isLocalHost(value)) {
    return `http://${value}`;
  }
  if (
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(value) ||
    /^(?:about|chrome|devtools|data|file|view-source):/iu.test(value)
  ) {
    return value;
  }
  if (isLikelyHost(value)) {
    return `https://${value}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
}

function isLocalHost(value: string): boolean {
  return (
    /^localhost(?::\d+)?(?:[/?#].*)?$/iu.test(value) ||
    /^127(?:\.\d{1,3}){3}(?::\d+)?(?:[/?#].*)?$/u.test(value) ||
    /^[a-z0-9-]+:\d+(?:[/?#].*)?$/iu.test(value)
  );
}

function isLikelyHost(value: string): boolean {
  return !/\s/u.test(value) && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#].*)?$/iu.test(value);
}
