import type { Admission } from "@aperture-browser/session-client";
import { TapGestureRecognizer, Text, TextInput, useWindowScene, View } from "nitro-ui-renderer";
import { useEffect, useMemo, useRef, useState } from "react";
import { admissionOf, openedBy } from "./link.ts";
import { Shown } from "./Shown.tsx";

/** Asks for a link to a session, or takes the one it was opened with, and shows the session. */
export function App() {
  const scene = useWindowScene();
  const [admission, setAdmission] = useState(() =>
    scene.initialURLs.map(openedBy).findLast((found) => found !== undefined),
  );
  useEffect(() => {
    const opening = scene.addOnOpenURLListener((url) => setAdmission(openedBy(url)));
    return () => opening.remove();
  }, [scene]);

  return admission === undefined ? (
    <Asking onAdmission={setAdmission} />
  ) : (
    <Shown key={`${admission.url} ${admission.token}`} admission={admission} />
  );
}

function Asking({ onAdmission }: { readonly onAdmission: (admission: Admission) => void }) {
  const written = useRef("");
  const open = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      const admission = admissionOf(written.current);
      if (admission !== undefined) {
        onAdmission(admission);
      }
    };
    return [tap];
  }, [onAdmission]);

  return (
    <View layout={{ flex: 1, justifyContent: "center", gap: 12, padding: 24 }}>
      <Text>Link to a session, as a ticket has it</Text>
      <TextInput
        layout={{ padding: 10, borderWidth: 1 }}
        style={{ borderColor: "#71717a", cornerRadius: 8 }}
        placeholder="https://aperture.example.com/n/node/sessions/id/?token=…"
        onTextChanged={({ text }) => {
          written.current = text;
        }}
      />
      <Text layout={{ alignSelf: "center", padding: 12 }} gestureRecognizers={open}>
        Open
      </Text>
    </View>
  );
}
