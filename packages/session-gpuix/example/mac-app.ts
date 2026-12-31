// Makes `example/dist/Aperture gpuix.app` of the example, on a Mac: `bun example/mac-app.ts`.
import { $ } from "bun";
import { fileURLToPath } from "node:url";

const NAME = "Aperture gpuix";

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundleIdentifier</key><string>aperture.session-gpuix.example</string>
  <key>CFBundleExecutable</key><string>${NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.0.0</string>
  <key>CFBundleVersion</key><string>0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`;

const own = fileURLToPath(new URL(".", import.meta.url));
const app = `${own}dist/${NAME}.app`;
await $`rm -rf ${app}`;
await $`mkdir -p ${app}/Contents/MacOS`;
await Bun.write(`${app}/Contents/Info.plist`, PLIST);

const made = await Bun.build({
  entrypoints: [`${own}app.tsx`],
  compile: { outfile: `${app}/Contents/MacOS/${NAME}` },
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      // Through a `require` of its own the bundler does not see the renderer's library.
      name: "renderer",
      setup: (build) => {
        build.onLoad({ filter: /@gpuix\/native\/index\.js$/ }, async ({ path }) => {
          const text = await Bun.file(path).text();
          return {
            loader: "js",
            contents: text.replace("const require = createRequire(import.meta.url)", ""),
          };
        });
      },
    },
  ],
});
if (!made.success) {
  throw new AggregateError(made.logs, "The example was not built");
}
// Signed by nobody, but Macs with Apple's chips start nothing without a signature.
await $`codesign --force --deep --sign - ${app}`;
console.log(`Made ${app}`);
