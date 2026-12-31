import { connect } from "@aperture-browser/session-client";
import { gpuixPlatform, SessionPicture } from "@aperture-browser/session-gpuix";
import { render } from "@gpuix/react";
import { argv, env } from "node:process";
import { useSyncExternalStore } from "react";

const link = argv[2];
if (link === undefined) {
  throw new Error("Give the link of a session: bun example/app.tsx <link>");
}
const { origin, pathname, searchParams } = new URL(link);

const session = connect({
  url: `${origin}${pathname}`,
  token: searchParams.get("token") ?? undefined,
  platform: gpuixPlatform,
});

function App() {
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

const [width, height] = (env.SIZE ?? "1280x800").split("x").map(Number);
render(<App />, { title: "Aperture", width, height, focus: env.GPUIX_BACKGROUND !== "1" });
