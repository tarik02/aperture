import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { validateConsoleToken } from "./account-gate.ts";
import { mountSignIn } from "./sign-in-view.ts";
import { queryKeys } from "#/lib/query-keys.ts";
import { tellSigned } from "#/lib/sign.ts";
import { keepToken } from "#/lib/token.ts";

export function SignInPage() {
  const container = useRef<HTMLDivElement>(null);
  const queries = useQueryClient();

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    return mountSignIn(element, {
      validateToken: validateConsoleToken,
      signedIn: (token) => {
        if (token !== undefined) {
          keepToken(token);
        } else {
          tellSigned("in");
          void queries.invalidateQueries({ queryKey: queryKeys.account });
          void queries.invalidateQueries({ queryKey: queryKeys.person });
        }
      },
    });
  }, [queries]);

  return <div ref={container} className="aperture:h-full" />;
}
