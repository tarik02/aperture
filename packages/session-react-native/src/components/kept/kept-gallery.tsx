import type { Size } from "@aperture-browser/session-client";
import {
  formatStarted,
  type Kept,
  keptPage,
  keptSize,
  useAwake,
  useKeptGallery,
  useSession,
} from "@aperture-browser/workbench-core";
import { useRef, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { IconButton } from "../../ui/button.tsx";
import { Dialog } from "../../ui/dialog.tsx";
import { Floats } from "../../ui/floats.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { useLayout } from "../../workbench/layout.ts";
import { Bar, BAR_HEIGHT, barButton, SaveButton } from "./bars.tsx";
import { KeptList } from "./kept-list.tsx";
import { KeptFacts } from "./kept-parts.tsx";
import { RecordingView, type RecordingViewHandle } from "./recording-view.tsx";

/** Until what is shown has told its size. */
const UNKNOWN: Size = { width: 1280, height: 720 };
const NARROWEST = 416;
const AROUND = 32;
const BARS_STAY_MS = 2500;
const STEP = 5;

/** What `view` of the workbench has it show: as a dialog, and all over a phone's screen. */
export function KeptGallery() {
  const { features, viewed } = useWorkbench();
  return <Floats>{viewed === undefined || !features.recordings ? null : <Gallery />}</Floats>;
}

function Gallery() {
  const { view } = useWorkbench();
  const { kept, showing, shown, newer, older } = useKeptGallery();
  const { colors, radii } = useTheme();
  const { isPhone } = useLayout();
  const { room, edges } = useSurface();
  const recording = useRef<RecordingViewHandle>(null);
  const [isListed, setListed] = useState(false);
  const [told, setTold] = useState<{ readonly id: string; readonly size: Size }>();
  const [playing, setPlaying] = useState<string | undefined>(undefined);
  const [isAwake, wake] = useAwake(BARS_STAY_MS);
  const [isOnBar, setOnBar] = useState(false);
  const [hasMenu, setMenu] = useState(false);

  const isPlaying = playing !== undefined && playing === shown?.id;
  const bar = {
    isShown: isAwake || isOnBar || hasMenu || isListed || !isPlaying,
    onOver: setOnBar,
  };
  const close = () => view(undefined);
  const woken = (act: (() => void) | undefined) =>
    act &&
    (() => {
      wake();
      act();
    });
  const size =
    (told !== undefined && told.id === shown?.id ? told.size : undefined) ??
    (shown === undefined ? undefined : keptSize(shown)) ??
    UNKNOWN;
  const around = isPhone ? edges : { top: 0, right: 0, bottom: 0, left: 0 };
  const head = BAR_HEIGHT + around.top;

  return (
    <Dialog
      label="Recordings and screenshots"
      style={[
        styles.gallery,
        isPhone
          ? StyleSheet.absoluteFill
          : {
              ...fitted(size, room),
              borderRadius: radii.xl,
              boxShadow: `0 0 0 1px ${fade(colors.foreground, 0.1)}`,
            },
      ]}
      onClose={close}
      onKey={(key) => {
        wake();
        switch (key) {
          case " ": {
            recording.current?.toggle();
            return true;
          }
          case "ArrowLeft":
          case "ArrowRight": {
            recording.current?.seekBy(key === "ArrowLeft" ? -STEP : STEP);
            return true;
          }
          default: {
            return false;
          }
        }
      }}
      onPointerMove={wake}
    >
      <Shown
        bar={bar}
        kept={shown}
        recording={recording}
        onMenu={setMenu}
        onPlaying={(isNow) => setPlaying(isNow ? shown?.id : undefined)}
        onSize={(now) => shown !== undefined && setTold({ id: shown.id, size: now })}
        onUse={wake}
      />
      <Bar
        {...bar}
        style={[
          styles.head,
          {
            height: head,
            paddingLeft: around.left + 12,
            paddingRight: around.right + 4,
            paddingTop: around.top,
          },
        ]}
      >
        <Title isPhone={isPhone} kept={shown} />
        {shown?.kind === "screenshot" ? <SaveButton file={shown.screenshot.file} /> : null}
        <IconButton {...barButton} icon="chevronLeft" label="Newer" onPress={woken(newer)} />
        <IconButton {...barButton} icon="chevronRight" label="Older" onPress={woken(older)} />
        <IconButton
          {...barButton}
          icon="panelRight"
          isOpen={isListed}
          label="All recordings and screenshots"
          onPress={() => setListed(!isListed)}
        />
        <IconButton {...barButton} icon="close" label="Close" onPress={close} />
      </Bar>
      {isListed ? (
        <KeptList
          bottom={around.bottom}
          kept={kept}
          right={around.right}
          showing={showing}
          top={head}
          onView={(id) => {
            wake();
            setListed(false);
            view(id);
          }}
        />
      ) : null}
    </Dialog>
  );
}

/** As large as the window lets it be, and no larger than it is. */
const fitted = ({ width, height }: Size, room: Size): Size => {
  const shape = width / height;
  const wide = Math.max(
    Math.min(width, room.width - AROUND, (room.height - AROUND) * shape),
    Math.min(NARROWEST, room.width - AROUND / 2),
  );
  return { width: wide, height: Math.min(wide / shape, room.height - AROUND) };
};

function Shown({
  kept,
  recording,
  ...view
}: Omit<Parameters<typeof RecordingView>[0], "kept" | "ref"> & {
  readonly kept: Kept | undefined;
  readonly recording: Parameters<typeof RecordingView>[0]["ref"];
}) {
  const session = useSession();
  if (kept === undefined) {
    return (
      <View style={styles.gone}>
        <Text color={fade("#ffffff", 0.8)} style={styles.goneSaid}>
          It is no longer in the session's files.
        </Text>
      </View>
    );
  }
  return kept.kind === "recording" ? (
    <RecordingView key={kept.id} ref={recording} kept={kept} {...view} />
  ) : (
    <Image
      key={kept.id}
      accessibilityLabel={keptPage(kept)}
      fadeDuration={0}
      resizeMode="contain"
      source={{ uri: session.fileUrl(kept.screenshot.file) }}
      style={StyleSheet.absoluteFill}
    />
  );
}

function Title({ kept, isPhone }: { readonly kept: Kept | undefined; readonly isPhone: boolean }) {
  if (kept === undefined) {
    return (
      <View style={styles.title}>
        <Text lines={1} size="xs" weight="500">
          Recordings and screenshots
        </Text>
      </View>
    );
  }
  return (
    <View style={isPhone ? styles.title : [styles.title, styles.inARow]}>
      <Text lines={1} size="xs" style={styles.when} weight="500">
        {formatStarted(kept.at)}
      </Text>
      <KeptFacts kept={kept} />
      {isPhone ? null : (
        <Text lines={1} size="xs" style={styles.page} tone="mutedForeground">
          {keptPage(kept)}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  gallery: { backgroundColor: "#000000", overflow: "hidden" },
  head: { alignItems: "center", flexDirection: "row", top: 0 },
  title: { flex: 1 },
  inARow: { alignItems: "center", flexDirection: "row", gap: 8 },
  when: { fontVariant: ["tabular-nums"] },
  page: { flex: 1 },
  gone: { flex: 1, justifyContent: "center", paddingHorizontal: 16 },
  goneSaid: { textAlign: "center" },
});
