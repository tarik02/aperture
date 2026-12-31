import type { Session } from "@aperture-browser/session-client";
import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { type KeptSessionState, useSessionSnapshot } from "../hooks.ts";
import type { NativePlatform } from "../platform.ts";
import { SessionPicture, type SessionPictureHandle } from "../session-picture.tsx";
import { Notices } from "./notices.tsx";
import { PagePopover, PageSheet } from "./page-menu.tsx";
import { PhoneBar } from "./phone-bar.tsx";
import { PhoneMenu } from "./phone-menu.tsx";
import { TabStrip } from "./tab-strip.tsx";
import { TabSwitcher } from "./tab-switcher.tsx";
import { type Edges, EdgesContext, useColors } from "./theme.ts";
import { Toolbar } from "./toolbar.tsx";

export interface LayoutProps {
  readonly kept: KeptSessionState;
  readonly session: Session;
  readonly platform: NativePlatform;
  readonly edges: Edges;
  /** How much of the browser the keyboard on the screen covers, from below. */
  readonly covered: number;
}

const useWatched = (session: Session) => {
  const { targets, selected } = useSessionSnapshot(session);
  return targets.find((target) => target.tab === selected);
};

/** As on a phone: the page, a bar at the foot, and sheets for the rest. */
export function NarrowLayout({ kept, session, platform, edges, covered }: LayoutProps) {
  const watched = useWatched(session);
  const picture = useRef<SessionPictureHandle>(null);
  const [open, setOpen] = useState<"address" | "tabs" | "menu" | undefined>(undefined);
  const close = () => setOpen(undefined);
  const isEditing = open === "address";
  // The bar leaves its place to the page while something is written into that.
  const isTyping = covered > 0 && !isEditing;

  return (
    <EdgesContext value={edges}>
      <View
        style={[
          styles.browser,
          {
            paddingBottom: isTyping ? covered : 0,
            paddingLeft: edges.left,
            paddingRight: edges.right,
            paddingTop: edges.top,
          },
        ]}
      >
        <SessionPicture ref={picture} session={session} platform={platform}>
          <Notices kept={kept} session={session} platform={platform} />
        </SessionPicture>
        {isTyping ? null : (
          // Over the page, which keeps its size while the address is typed.
          <View
            style={{
              transform: [{ translateY: isEditing ? -Math.max(covered - edges.bottom, 0) : 0 }],
            }}
          >
            <PhoneBar
              session={session}
              watched={watched}
              isEditing={isEditing}
              onEdit={(edits) => setOpen(edits ? "address" : undefined)}
              onTabs={() => setOpen("tabs")}
              onMenu={() => setOpen("menu")}
            />
          </View>
        )}
        <TabSwitcher session={session} isOpen={open === "tabs"} onClose={close} />
        <PhoneMenu
          session={session}
          platform={platform}
          watched={watched}
          isOpen={open === "menu"}
          onClose={close}
          onType={() => picture.current?.focus()}
        />
        <PageSheet session={session} platform={platform} />
      </View>
    </EdgesContext>
  );
}

/** As in a window: the tabs in a row, the address below them, and the page. */
export function WideLayout({ kept, session, platform, edges, covered }: LayoutProps) {
  const colors = useColors();
  const watched = useWatched(session);
  return (
    <View
      style={[
        styles.browser,
        {
          paddingBottom: Math.max(covered, edges.bottom),
          paddingLeft: edges.left,
          paddingRight: edges.right,
        },
      ]}
    >
      <View style={{ backgroundColor: colors.fill, height: edges.top }} />
      <TabStrip session={session} />
      <Toolbar session={session} watched={watched} />
      <SessionPicture session={session} platform={platform}>
        <Notices kept={kept} session={session} platform={platform} />
        <PagePopover session={session} platform={platform} />
      </SessionPicture>
    </View>
  );
}

const styles = StyleSheet.create({
  browser: { flex: 1 },
});
