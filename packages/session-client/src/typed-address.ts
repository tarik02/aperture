/** What an address says of where its page is from. */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host === ""
      ? parsed.protocol.replace(/:$/u, "")
      : parsed.host.replace(/^www\./u, "");
  } catch {
    return url;
  }
}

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
