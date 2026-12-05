import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { mountPasswordSetup } from "./password-setup-view.ts";

export function PasswordSetupPage({ page }: { page: "setup" | "invite" }) {
  const container = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const queries = useQueryClient();
  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    return mountPasswordSetup(element, page, () => {
      void queries
        .invalidateQueries()
        .then(() => navigate({ to: page === "setup" ? "/" : "/-/sessions" }));
    });
  }, [page, navigate, queries]);
  return <div ref={container} className="aperture:h-full" />;
}
