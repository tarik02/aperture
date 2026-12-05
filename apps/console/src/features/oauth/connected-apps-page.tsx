import { Button } from "@aperture-browser/ui/components/button";
import { Plug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PageHeaderActions } from "#/components/page-header-actions.tsx";
import { McpSetupDialog } from "#/features/mcp/mcp-setup-dialog.tsx";
import { mountConnectedApps } from "./connected-apps-view.ts";

export function ConnectedAppsPage() {
  const outlet = useRef<HTMLDivElement>(null);
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    const container = outlet.current;
    return container === null
      ? undefined
      : mountConnectedApps(container, () => setConnecting(true));
  }, []);
  return (
    <>
      <PageHeaderActions>
        <Button size="sm" data-console-mcp-open onClick={() => setConnecting(true)}>
          <Plug />
          Connect an MCP client
        </Button>
      </PageHeaderActions>
      <div ref={outlet} className="aperture:h-full" />
      <McpSetupDialog open={connecting} onOpenChange={setConnecting} />
    </>
  );
}
