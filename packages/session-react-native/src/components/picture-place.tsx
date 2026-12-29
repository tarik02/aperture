import { pictureBox } from "@aperture-browser/session-client";
import { useWatchedTarget } from "@aperture-browser/workbench-core";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";

/** Where the watched tab's picture is. `scale` is how large a point of the page is there. */
export function PicturePlace({ children }: { readonly children: (scale: number) => ReactNode }) {
  const watched = useWatchedTarget();
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const box = watched === undefined ? stage : pictureBox(stage, watched);
  return (
    <View
      pointerEvents="box-none"
      style={styles.stage}
      onLayout={({ nativeEvent: { layout } }) =>
        setStage({ width: layout.width, height: layout.height })
      }
    >
      <View pointerEvents="box-none" style={[styles.picture, box]}>
        {children(watched === undefined ? 1 : box.width / Math.max(watched.width, 1))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  picture: { overflow: "hidden" },
});
