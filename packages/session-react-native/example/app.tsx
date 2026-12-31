import { useState } from "react";
import {
  type Insets,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
} from "react-native";
import { type Admission, type NativePlatform, ApertureSession } from "../src/index.ts";

export { nativePlatform } from "../src/index.ts";

/**
 * A session's own address, as `url` of a ticket has it: what comes before the `?` is the
 * session, and `token` lets its holder in.
 */
const admissionOf = (link: string): Admission | undefined => {
  const [, url, query = ""] = /^(https?:\/\/[^?#\s]+)(?:\?([^#\s]*))?/u.exec(link.trim()) ?? [];
  if (url === undefined) {
    return undefined;
  }
  return { url, token: new URLSearchParams(query).get("token") ?? undefined };
};

export interface AppProps {
  readonly platform: NativePlatform;
  /** A link to open at once, for whoever starts the app from a script. */
  readonly link?: string | undefined;
  /** What the system has over the edges of the screen. */
  readonly insets?: Insets | undefined;
}

/** Asks for a link to a session, and shows the session. */
export function App({ platform, link = "", insets }: AppProps) {
  const isDark = useColorScheme() === "dark";
  const color = isDark ? "#fafafa" : "#18181b";
  const [written, setWritten] = useState(link);
  const [admission, setAdmission] = useState(() => admissionOf(link));
  const open = () => setAdmission(admissionOf(written));

  return (
    <View style={[styles.app, { backgroundColor: isDark ? "#09090b" : "#ffffff" }]}>
      {admission === undefined ? (
        <View style={styles.asking}>
          <Text style={{ color }}>Link to a session, as a ticket has it</Text>
          <TextInput
            accessibilityLabel="Link to a session"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            inputMode="url"
            placeholder="https://aperture.example.com/n/node/sessions/id/?token=…"
            placeholderTextColor="#71717a"
            style={[styles.link, { color }]}
            value={written}
            onChangeText={setWritten}
            onSubmitEditing={open}
          />
          <Pressable accessibilityRole="button" style={styles.open} onPress={open}>
            <Text style={{ color }}>Open</Text>
          </Pressable>
        </View>
      ) : (
        <ApertureSession
          key={admission.url}
          platform={platform}
          // An app with a backend asks it for a new ticket here.
          admit={async () => admission}
          insets={insets}
          name="React Native"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  asking: { flex: 1, justifyContent: "center", gap: 12, padding: 24 },
  link: { borderColor: "#71717a", borderRadius: 8, borderWidth: 1, padding: 10 },
  open: { alignItems: "center", padding: 12 },
});
