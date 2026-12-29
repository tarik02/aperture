import type { FileRequest } from "@aperture-browser/session-client";
import type { FileAnswer } from "@aperture-browser/workbench-core";
import { StyleSheet, View } from "react-native";
import { fade } from "../../theme/color.ts";
import { Button } from "../../ui/button.tsx";
import { Text } from "../../ui/text.tsx";
import type { Files } from "../../workbench/files.ts";
import { ASKS } from "../tabs/tab-asides.tsx";

/** What a page asks for, and the ways to answer it. */
export function FileRequestBar({
  request,
  answer,
  pick,
}: {
  readonly request: FileRequest;
  readonly answer: FileAnswer;
  readonly pick: Files["pick"];
}) {
  const hasChosen = answer.chosen.length > 0;
  const upload =
    pick === undefined ? null : (
      <Button
        key="upload"
        icon="arrowUpFromLine"
        title="Upload…"
        variant={hasChosen ? "secondary" : "default"}
        onPress={pick.act}
      />
    );
  const give = (
    <Button
      key="give"
      icon="check"
      title={answer.label}
      variant={hasChosen ? "default" : "secondary"}
      onPress={answer.give}
    />
  );
  return (
    <View
      style={[
        styles.request,
        { backgroundColor: fade(ASKS, 0.1), borderBottomColor: fade(ASKS, 0.4) },
      ]}
    >
      <Text weight="500">
        {request.multiple ? "The page asks for files" : "The page asks for a file"}
      </Text>
      <View style={styles.answers}>
        {hasChosen ? [give, upload] : [upload, give]}
        <View style={styles.cancel}>
          <Button title="Cancel" variant="ghost" onPress={answer.dismiss} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  request: { borderBottomWidth: 1, gap: 8, padding: 10 },
  answers: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  cancel: { marginLeft: "auto" },
});
