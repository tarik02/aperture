import type { Size, Target, VideoFormat, VideoQuality } from "@aperture-browser/session-client";
import {
  formatScale,
  FRAME_RATES,
  parseSize,
  PICTURE_WAYS,
  pictureShown,
  pictureStatus,
  SCALES,
  sizeId,
  useSession,
  useSessionSnapshot,
  useShownPointers,
  useWatchedTarget,
  VIDEO_FORMATS,
  VIDEO_QUALITIES,
  VIEWPORTS,
} from "@aperture-browser/workbench-core";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "../ui/button.tsx";
import { Field } from "../ui/field.tsx";
import {
  MenuCheckboxItem,
  type MenuChoice,
  MenuLabel,
  MenuRadioGroup,
  MenuSeparator,
} from "../ui/menu/item.tsx";
import { useMenuRoot } from "../ui/menu/level.ts";
import { MenuSub } from "../ui/menu/menu-sub.tsx";
import { Text } from "../ui/text.tsx";
import { useWorkbench } from "../workbench/context.tsx";

const FORMATS: readonly VideoFormat[] = [
  "h264",
  "full-chroma",
  "h265",
  "vp9",
  "vp9-full-chroma",
  "av1",
];

const QUALITIES: readonly MenuChoice<VideoQuality | undefined>[] = [
  { value: undefined, title: "Auto", detail: "As much as the link carries." },
  { value: "low", title: VIDEO_QUALITIES.low },
  { value: "medium", title: VIDEO_QUALITIES.medium },
  { value: "full", title: VIDEO_QUALITIES.full },
];

const RATES: readonly MenuChoice<number | undefined>[] = [
  { value: undefined, title: "Auto" },
  ...FRAME_RATES.map((fps) => ({ value: fps, title: `${fps} fps` })),
];

export function PictureItems() {
  const session = useSession();
  const { picture, connection } = useSessionSnapshot();
  const { settings } = picture;
  const shown = pictureShown(picture);
  const ways = PICTURE_WAYS.map(({ way, label, detail }) => {
    const isOff = !picture.ways.includes(way);
    return { value: way, title: label, detail: isOff ? "It is not shown here." : detail, isOff };
  });
  const formats = [
    { value: undefined, title: "Auto" },
    ...FORMATS.map((format) => ({
      value: format,
      title: VIDEO_FORMATS[format],
      isOff: !picture.formats.includes(format),
    })),
  ];

  return (
    <>
      <MenuLabel
        detail={connection.state === "open" ? pictureStatus(picture) : "Not connected"}
        title="Picture"
      />
      <MenuSub title="Transport" value={shown.way} width={256}>
        <MenuRadioGroup
          choices={ways}
          label="How the picture comes"
          value={picture.way}
          onChoose={(way) => session.setPicture({ way })}
        />
      </MenuSub>
      <MenuSub isOff={!shown.encoded} title="Codec" value={shown.format} width={192}>
        <MenuRadioGroup
          choices={formats}
          label="Codec"
          value={settings.format}
          onChoose={(format) => session.setPicture({ format })}
        />
      </MenuSub>
      <MenuSub isOff={!shown.encoded} title="Quality" value={shown.quality} width={256}>
        <MenuRadioGroup
          choices={QUALITIES}
          label="Quality"
          value={settings.quality}
          onChoose={(quality) => session.setPicture({ quality })}
        />
      </MenuSub>
      <MenuSub isOff={!shown.encoded} title="Frame rate" value={shown.fps} width={160}>
        <MenuRadioGroup
          choices={RATES}
          label="Frames a second at most"
          value={settings.fps}
          onChoose={(fps) => session.setPicture({ fps })}
        />
      </MenuSub>
    </>
  );
}

export function PointersItem() {
  const { features } = useWorkbench();
  const [shown, show] = useShownPointers();
  return features.presence ? (
    <MenuCheckboxItem
      icon="mousePointer"
      isChecked={shown}
      title="Show the others' pointers"
      onChange={show}
    />
  ) : null;
}

const SIZES_TO_CHOOSE = VIEWPORTS.map((preset) => ({
  value: sizeId(preset),
  title: preset.label,
  detail: preset.detail,
}));

const SCALES_TO_CHOOSE = SCALES.map((scale) => ({
  value: formatScale(scale),
  title: `${formatScale(scale)}x`,
}));

export function ViewportItems() {
  const session = useSession();
  const { connection, features, fit } = useSessionSnapshot();
  const watched = useWatchedTarget();
  const resizes = connection.state === "open" && features.tabs.write && watched !== undefined;

  const setSize = (id: string) => {
    const preset = VIEWPORTS.find((one) => sizeId(one) === id);
    if (preset !== undefined) {
      session.setViewport({ width: preset.width, height: preset.height });
    }
  };
  return (
    <>
      <MenuLabel title="Viewport" />
      <MenuCheckboxItem
        icon="maximize"
        isChecked={fit}
        title="Fit to this window"
        onChange={
          resizes
            ? (fits) =>
                // Says the size the target has, which ends the fitting and changes nothing else.
                session.setViewport(fits ? "fit" : { width: watched.width, height: watched.height })
            : undefined
        }
      />
      <MenuSub
        isOff={!resizes}
        title="Size"
        value={watched === undefined ? "" : `${watched.width} × ${watched.height}`}
        width={240}
      >
        <MenuRadioGroup
          choices={SIZES_TO_CHOOSE}
          label="Size of the viewport"
          value={watched === undefined || fit ? undefined : sizeId(watched)}
          onChoose={setSize}
        />
        <MenuSeparator />
        {watched === undefined ? null : (
          <CustomViewport
            key={sizeId(watched)}
            target={watched}
            onApply={(size) => session.setViewport(size)}
          />
        )}
      </MenuSub>
      <MenuSub
        isOff={!resizes}
        title="Scale"
        value={watched === undefined ? "" : `${formatScale(watched.scale)}x`}
        width={160}
      >
        <MenuRadioGroup
          choices={SCALES_TO_CHOOSE}
          label="Pixels to a logical pixel"
          value={watched === undefined ? undefined : formatScale(watched.scale)}
          onChoose={(scale) => session.setScale(Number(scale))}
        />
      </MenuSub>
    </>
  );
}

function CustomViewport({
  target,
  onApply,
}: {
  readonly target: Target;
  readonly onApply: (size: Size) => void;
}) {
  const { close } = useMenuRoot();
  const [width, setWidth] = useState(String(target.width));
  const [height, setHeight] = useState(String(target.height));
  const size = parseSize(width, height);
  const isSame = size?.width === target.width && size.height === target.height;
  const apply = size === undefined || isSame ? undefined : () => onApply(size);
  return (
    <View style={styles.custom}>
      <MenuLabel title="Custom" />
      <View style={styles.sides}>
        <SideField label="Width" value={width} onChange={setWidth} onEscape={close} />
        <SideField label="Height" value={height} onChange={setHeight} onEscape={close} />
      </View>
      <View style={styles.apply}>
        <Button title="Apply" onPress={apply} />
      </View>
    </View>
  );
}

function SideField({
  label,
  value,
  onChange,
  onEscape,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onEscape: () => void;
}) {
  return (
    <View style={styles.side}>
      <Text size="xs" tone="mutedForeground">
        {label}
      </Text>
      <View style={styles.field}>
        <Field
          inputMode="numeric"
          label={label}
          value={value}
          onChange={(typed) => onChange(typed.replaceAll(/\D/gu, ""))}
          onEscape={onEscape}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  custom: { paddingBottom: 6 },
  sides: { flexDirection: "row", gap: 8, paddingHorizontal: 6 },
  side: { flex: 1, gap: 4 },
  field: { flexDirection: "row" },
  apply: { paddingHorizontal: 6, paddingTop: 8 },
});
