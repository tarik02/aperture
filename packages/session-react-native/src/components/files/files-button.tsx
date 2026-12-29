import { useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { type Color, fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { Popover } from "../../ui/popover.tsx";
import { Pulse } from "../../ui/pulse.tsx";
import { type Anchor, useSurface, type ViewRef } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { type Files, useFiles } from "../../workbench/files.ts";
import { ASKS } from "../tabs/tab-asides.tsx";
import { ARRIVED } from "./file-row.tsx";
import { FilesView } from "./files-view.tsx";

const WIDTH = 354;
const HIGHEST = 512;
const AROUND = 96;

/**
 * The session's files, from a button of the toolbar. The panel opens by itself when a page
 * asks for a file and when a download is done.
 */
export function SessionFilesButton() {
  const files = useFiles();
  const { open, setOpen, label } = files;
  const { features } = useWorkbench();
  const { colors, radii } = useTheme();
  const { locate, room } = useSurface();
  const button = useRef<ViewRef>(null);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  useLayoutEffect(
    () => setAnchor(open ? locate(button.current) : undefined),
    [open, locate, features.files],
  );

  if (!features.files) {
    return null;
  }
  const isNews = files.arrived.length > 0 && !open;
  return (
    <>
      <View
        style={{
          borderRadius: radii.md,
          boxShadow: isNews
            ? `0 0 0 1px ${colors.background}, 0 0 0 3px ${fade(ARRIVED, 0.6)}`
            : undefined,
        }}
      >
        <IconButton
          ref={button}
          icon="folderOpen"
          isOpen={open}
          label={label}
          onPress={() => setOpen(!open)}
        >
          <FilesMark files={files} />
        </IconButton>
      </View>
      <Popover
        anchor={anchor}
        label="Files"
        placement="bottom-end"
        style={[
          styles.panel,
          {
            maxHeight: Math.min(HIGHEST, room.height - AROUND),
            width: Math.min(WIDTH, room.width - 16),
          },
        ]}
        onClose={() => setOpen(false)}
      >
        <FilesView files={files} />
      </Popover>
    </>
  );
}

function FilesMark({ files: { request, busy, arrived, open } }: { readonly files: Files }) {
  const { colors } = useTheme();
  if (request !== undefined) {
    return (
      <Pulse
        style={[
          styles.asks,
          { backgroundColor: ASKS, boxShadow: `0 0 0 2px ${colors.background}` },
        ]}
      />
    );
  }
  if (busy > 0) {
    return (
      <Badge back={colors.primary} text={colors.primaryForeground} weight="500" words={`${busy}`} />
    );
  }
  return arrived.length > 0 && !open ? (
    <Badge back={ARRIVED} text="#ffffff" weight="600" words={`+${arrived.length}`} />
  ) : null;
}

function Badge({
  back,
  text,
  weight,
  words,
}: {
  readonly back: Color;
  readonly text: Color;
  readonly weight: "500" | "600";
  readonly words: string;
}) {
  return (
    <View style={[styles.badge, { backgroundColor: back }]}>
      <Text color={text} style={styles.count} weight={weight}>
        {words}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 0, overflow: "hidden", padding: 0 },
  asks: { borderRadius: 4, height: 8, position: "absolute", right: 2, top: 2, width: 8 },
  badge: {
    alignItems: "center",
    borderRadius: 7,
    height: 14,
    justifyContent: "center",
    minWidth: 14,
    paddingHorizontal: 2,
    position: "absolute",
    right: -2,
    top: -2,
  },
  count: { fontSize: 9, lineHeight: 14 },
});
