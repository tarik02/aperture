import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { consoleRuntime } from "#/lib/api.ts";

const CHECK_INTERVAL_MS = 5 * 60_000;
const ENTRY_SCRIPT = /<script[^>]*type="module"[^>]*src="([^"]+)"/u;

// A built page's scripts are under /assets/; a development server's are not.
const built = () => document.querySelector('script[type="module"][src^="/assets/"]') !== null;

// Whether the window runs the build that names this entry. Not the first module script there
// is: an extension may put its own before it, which is then taken for another build.
const loaded = (entry: string) =>
  [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')].some(
    (script) => script.getAttribute("src") === entry,
  );

const deployedEntry = (signal: AbortSignal) =>
  consoleRuntime.runPromise(
    HttpClient.get("/", { headers: { accept: "text/html" } }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.map((html) => ENTRY_SCRIPT.exec(html)?.[1] ?? null),
      Effect.orElseSucceed(() => null),
    ),
    { signal },
  );

/**
 * A window keeps the build it loaded, while the server answers with whatever was deployed
 * last. The entry script's hashed name tells one build from another: once the page that is
 * served names another, a toast offers to reload, and the next navigation loads the page anew.
 */
export function useDeployWatch() {
  const router = useRouter();
  const stale = useRef(false);
  const active =
    import.meta.env.PROD && typeof document !== "undefined" && built() && !stale.current;

  useQuery({
    queryKey: ["deploy-watch"],
    enabled: active,
    refetchInterval: CHECK_INTERVAL_MS,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async ({ signal }) => {
      if (stale.current) {
        return null;
      }
      const deployed = await deployedEntry(signal);
      if (deployed === null || loaded(deployed) || stale.current) {
        return deployed;
      }
      stale.current = true;
      toast.info("A new version of Aperture is available", {
        id: "deploy-watch",
        duration: Infinity,
        action: { label: "Reload", onClick: () => window.location.reload() },
      });
      return deployed;
    },
  });

  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (stale.current) {
          window.location.assign(toLocation.href);
        }
      }),
    [router],
  );
}
