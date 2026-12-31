import { connect, type Session } from "@aperture-browser/session-client";
import { gpuixPlatform, SessionPicture } from "@aperture-browser/session-gpuix";
import { render } from "@gpuix/react";
import { argv, env } from "node:process";
import { useState, useSyncExternalStore } from "react";

const open = (link: string) => {
  const { origin, pathname, searchParams } = new URL(link);
  return connect({
    url: `${origin}${pathname}`,
    token: searchParams.get("token") ?? undefined,
    platform: gpuixPlatform,
  });
};

function Watched({ session }: { readonly session: Session }) {
  const { connection, picture } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const said =
    connection.state === "open" ? picture.failure : (connection.reason ?? connection.state);
  return (
    <SessionPicture
      session={session}
      style={{ width: "100%", height: "100%", backgroundColor: "#101012" }}
    >
      {said === undefined ? null : (
        <div
          style={{
            position: "absolute",
            top: 12,
            left: 12,
            padding: 8,
            borderRadius: 6,
            backgroundColor: "#232326",
          }}
        >
          <text style={{ color: "#e8e8ea" }}>{said}</text>
        </div>
      )}
    </SessionPicture>
  );
}

function App({ link }: { readonly link: string | undefined }) {
  const [session, setSession] = useState(() => (link === undefined ? undefined : open(link)));
  const [typed, setTyped] = useState("");
  if (session !== undefined) {
    return <Watched session={session} />;
  }
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: 24,
        width: "100%",
        height: "100%",
        backgroundColor: "#101012",
      }}
    >
      <text style={{ color: "#e8e8ea" }}>The link of a session, and Enter</text>
      <input
        autoFocus
        value={typed}
        placeholder="http://127.0.0.1:7900/?token=…"
        style={{ padding: 8, borderRadius: 6, backgroundColor: "#232326", color: "#e8e8ea" }}
        onChange={({ value = "" }) => setTyped(value)}
        onSubmit={({ value = "" }) => {
          if (URL.canParse(value.trim())) {
            setSession(open(value.trim()));
          }
        }}
      />
    </div>
  );
}

const [width, height] = (env.SIZE ?? "1280x800").split("x").map(Number);
render(<App link={argv.slice(2).find((given) => URL.canParse(given))} />, {
  title: "Aperture",
  width,
  height,
  // Behind the other windows, for whoever only looks whether it works.
  focus: env.GPUIX_BACKGROUND !== "1",
});
