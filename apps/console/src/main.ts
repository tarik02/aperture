import { openConsole } from "#/features/auth/account-gate.ts";
import { mountPasswordSetup } from "#/features/auth/password-setup-view.ts";
import { mountGuest } from "#/features/share/guest-view.ts";
import { registerServiceWorker } from "#/lib/pwa.ts";
import "#/styles.css";

registerServiceWorker();

const root = document.getElementById("root");
if (root !== null) {
  const match = /^\/share\/([^/]+)\/?$/u.exec(location.pathname);
  const share = match?.[1];
  const path = location.pathname.replace(/\/$/u, "");
  const open = () =>
    openConsole(root, (account) => {
      if (location.pathname.replace(/\/$/u, "") === "/oauth/consent") {
        void import("./features/oauth/consent-view.ts").then(({ mountConsent }) =>
          mountConsent(root, account),
        );
        return;
      }
      void import("./react-entry.tsx").then(({ mountConsole }) => mountConsole(root));
    });

  if (share !== undefined) {
    mountGuest(root, share);
  } else if (path === "/setup" || path === "/invite") {
    const page = path === "/setup" ? "setup" : "invite";
    const dispose = mountPasswordSetup(root, page, () => {
      dispose?.();
      history.replaceState(null, "", page === "setup" ? "/" : "/-/sessions");
      open();
    });
  } else {
    open();
  }
}
