import { pageOf, repositoryUrl } from "./pages.ts";

const TITLE = /^# (.+)$/m;

/** What a page is called: its first heading, as GitHub shows it at the top of the file. */
export function titleOf(source: string): string | undefined {
  return TITLE.exec(source)?.[1]?.trim();
}

/**
 * Where a link written for GitHub leads from the site: to the page the file it names is here,
 * and to GitHub for the rest of the repository.
 */
export function resolveLink(from: string, url: string): string {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return url;
  const target = new URL(url, `file:///${from}`);
  const file = decodeURIComponent(target.pathname).replace(/^\/+|\/+$/g, "");
  const page = pageOf(file);
  if (page) return `/${page.slug}${target.hash}`;
  // GitHub sends a directory asked for as a file on to where it lists it.
  return `${repositoryUrl}/blob/master/${file}${target.hash}`;
}
