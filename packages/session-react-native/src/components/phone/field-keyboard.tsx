import { useInputState, useSessionSnapshot } from "@aperture-browser/workbench-core";
import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import { Icon } from "../../ui/icon.tsx";
import { Press } from "../../ui/press.tsx";
import { useSurface } from "../../ui/surface.tsx";
import { Text } from "../../ui/text.tsx";
import { useWorkbench } from "../../workbench/context.tsx";
import { Comes, Glass } from "./glass.tsx";

const KEYBOARD_COMES_MS = 500;

/** Offers the keyboard for a field of the page that no finger gave the focus. */
export function FieldKeyboard({
  isHidden,
  isAboveBar,
  onBrought,
}: {
  readonly isHidden: boolean;
  readonly isAboveBar: boolean;
  readonly onBrought: () => void;
}) {
  const { typing } = useSessionSnapshot();
  const { gives } = useInputState();
  const { focusSession } = useWorkbench();
  const { edges, covered } = useSurface();
  const isWanted = typing && gives && covered === 0;
  const [isThere, setThere] = useState(false);
  useEffect(() => {
    if (!isWanted) {
      setThere(false);
      return undefined;
    }
    const timer = setTimeout(() => setThere(true), KEYBOARD_COMES_MS);
    return () => clearTimeout(timer);
  }, [isWanted]);

  return (
    <Comes
      from={12}
      isThere={isThere && !isHidden}
      side="bottom"
      style={{ bottom: Math.max(edges.bottom, 6) + (isAboveBar ? 58 : 28), left: 0, right: 0 }}
    >
      <Glass>
        <Press
          keepsKeyboard
          label="Keyboard"
          style={() => styles.button}
          onPress={() => {
            focusSession();
            onBrought();
          }}
        >
          <Icon name="keyboard" />
          <Text weight="500">Keyboard</Text>
        </Press>
      </Glass>
    </Comes>
  );
}

const styles = StyleSheet.create({ button: { gap: 8, height: 36, paddingHorizontal: 14 } });
