import { countedFiles, type FileChoice, type FileRemoval } from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { mix } from "../../theme/color.ts";
import { useTheme } from "../../theme/theme.tsx";
import { Button } from "../../ui/button.tsx";
import { Text } from "../../ui/text.tsx";

/** What is done with the files that are chosen, below the list. */
export function ChosenFiles({
  choice: { chosen, set },
  removal,
  below,
}: {
  readonly choice: FileChoice;
  readonly removal: FileRemoval;
  readonly below: number;
}) {
  const { colors } = useTheme();
  const { removable, step } = removal;
  const isUnderway = step === "underway";
  const isAsked = step !== "none" && removable.length > 0;
  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: mix(colors.popover, colors.muted, 0.3),
          borderTopColor: colors.border,
          paddingBottom: 8 + below,
        },
      ]}
    >
      <Text
        size="xs"
        style={styles.said}
        tone={isAsked ? "destructive" : "mutedForeground"}
        weight="500"
      >
        {isAsked ? `Delete ${countedFiles(removable.length)}?` : `${chosen.length} selected`}
      </Text>
      <Button
        size="xs"
        title={isAsked ? "Cancel" : "Clear"}
        variant="ghost"
        onPress={
          isUnderway
            ? undefined
            : () => (isAsked ? removal.askForChosen(false) : set(chosen, false))
        }
      />
      {removable.length === 0 ? null : (
        <Button
          icon={isAsked ? "check" : "trash"}
          size="xs"
          title="Delete"
          variant="destructive"
          onPress={
            isUnderway
              ? undefined
              : () => (isAsked ? void removal.removeChosen() : removal.askForChosen(true))
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  said: { flex: 1, fontVariant: ["tabular-nums"] },
});
