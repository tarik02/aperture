{
  description = "aperture browser sessions";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
    crane.url = "github:ipetkov/crane";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      crane,
    }:
    flake-utils.lib.eachSystem [ "x86_64-linux" "aarch64-linux" ] (
      system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        lib = pkgs.lib;
        craneLib = crane.mkLib pkgs;
        nodeRuntime = pkgs.nodejs_26;
        pnpmLatest = pkgs.pnpm_11.override {
          nodejs-slim = nodeRuntime;
        };

        browserFonts = [
          pkgs.dejavu_fonts
          pkgs.liberation_ttf
          pkgs.noto-fonts
          pkgs.noto-fonts-cjk-sans
          pkgs.noto-fonts-color-emoji
          pkgs.roboto
        ];

        browserFontsCache =
          pkgs.runCommand "aperture-fontconfig-cache"
            {
              nativeBuildInputs = [ pkgs.fontconfig ];
            }
            ''
              mkdir -p "$out"
              conf="$(mktemp)"
              cat > "$conf" <<EOF
              <?xml version="1.0" encoding="UTF-8"?>
              <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
              <fontconfig>
              ${lib.concatMapStringsSep "\n" (font: "<dir>${font}</dir>") browserFonts}
              <cachedir>$out</cachedir>
              <include>${lib.getOutput "out" pkgs.fontconfig}/etc/fonts/conf.d</include>
              </fontconfig>
              EOF
              FONTCONFIG_FILE="$conf" fc-cache -f
            '';

        browserFontsConf = pkgs.writeText "aperture-fonts.conf" ''
          <?xml version="1.0" encoding="UTF-8"?>
          <!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
          <fontconfig>
            ${lib.concatMapStringsSep "\n" (font: "<dir>${font}</dir>") browserFonts}
            <cachedir>${browserFontsCache}</cachedir>
            <cachedir prefix="xdg">fontconfig</cachedir>
            <config>
              <rescan>
                <int>0</int>
              </rescan>
            </config>

            <include>${lib.getOutput "out" pkgs.fontconfig}/etc/fonts/conf.d</include>

            <alias binding="strong">
              <family>system-ui</family>
              <prefer><family>Noto Sans</family></prefer>
            </alias>
            <alias binding="strong">
              <family>-apple-system</family>
              <prefer><family>Noto Sans</family></prefer>
            </alias>
            <alias binding="strong">
              <family>BlinkMacSystemFont</family>
              <prefer><family>Noto Sans</family></prefer>
            </alias>
            <alias binding="strong">
              <family>Segoe UI</family>
              <prefer><family>Noto Sans</family></prefer>
            </alias>
            <alias binding="strong">
              <family>Helvetica Neue</family>
              <prefer><family>Liberation Sans</family></prefer>
            </alias>
            <alias binding="strong">
              <family>Segoe UI Symbol</family>
              <prefer><family>Noto Sans Symbols2</family></prefer>
            </alias>
          </fontconfig>
        '';

        # libwayland-cursor, which Chromium loads cursors through, ignores XCURSOR_THEME and
        # only ever opens the theme named "default"; without one it draws its built-in bitmaps.
        browserCursorPath = pkgs.runCommand "aperture-cursor-theme" { } ''
          mkdir -p $out
          ln -s ${pkgs.adwaita-icon-theme}/share/icons/Adwaita $out/default
        '';

        browserAppearance = lib.escapeShellArgs [
          "--set"
          "FONTCONFIG_FILE"
          browserFontsConf
          "--set"
          "XCURSOR_PATH"
          browserCursorPath
          "--set"
          "XCURSOR_THEME"
          "default"
          "--set"
          "XCURSOR_SIZE"
          "24"
        ];

        gtk3Schemas = lib.concatMapStringsSep ":" (schemas: "${schemas}/share/gsettings-schemas/${schemas.name}") [
          pkgs.gtk3
          pkgs.gsettings-desktop-schemas
        ];

        runtimeChromium =
          pkgs.runCommand "aperture-chromium-${pkgs.chromium.version}"
            {
              nativeBuildInputs = [ pkgs.makeWrapper ];
            }
            ''
              mkdir -p $out/bin $out/libexec
              cp -a ${pkgs.chromium.browser}/libexec/chromium $out/libexec/chromium
              chmod -R u+w $out/libexec/chromium
              rm -f \
                $out/libexec/chromium/locales/*.pak.info \
                $out/libexec/chromium/libVkLayer_khronos_validation.so

              makeWrapper $out/libexec/chromium/chromium $out/bin/chromium \
                --set CHROME_WRAPPER chromium \
                ${browserAppearance} \
                --prefix XDG_DATA_DIRS : ${gtk3Schemas} \
                --prefix LD_LIBRARY_PATH : ${
                  lib.makeLibraryPath [
                    pkgs.libva
                    pkgs.wayland
                    pkgs.gtk3
                    pkgs.krb5.lib
                  ]
                }

              if grep -qR -F '${pkgs.chromium.browser}' $out; then
                echo "runtime Chromium still references the unpruned package" >&2
                exit 1
              fi
            '';

        runtimeFirefox =
          pkgs.runCommand "aperture-firefox-${pkgs.firefox-esr-unwrapped.version}"
            {
              nativeBuildInputs = [ pkgs.makeWrapper ];
            }
            ''
              mkdir -p $out/bin
              find ${pkgs.firefox-esr-unwrapped}/lib -name libxul.so -printf '%h\n' > $out/bin/aperture-firefox-root
              test -s $out/bin/aperture-firefox-root
              export NODE_PATH=${pkgs.typescript_5}/lib/node_modules
              export PATH=${lib.makeBinPath [ nodeRuntime ]}:$PATH
              ${pkgs.python3}/bin/python3 ${./nix/firefox-devtools}/build.py \
                "$(cat $out/bin/aperture-firefox-root)" $out/share/aperture/firefox-devtools
              gzip -nk $out/share/aperture/firefox-devtools/{toolbox,parser-worker,pretty-print-worker,codemirror.bundle}.js
              makeWrapper ${lib.getExe pkgs.firefox-esr-unwrapped} $out/bin/firefox \
                ${browserAppearance} \
                --prefix XDG_DATA_DIRS : ${gtk3Schemas}:${pkgs.adwaita-icon-theme}/share \
                --prefix LD_LIBRARY_PATH : ${
                  lib.makeLibraryPath [
                    pkgs.ffmpeg-headless
                    pkgs.libglvnd
                    pkgs.libgbm
                    pkgs.libva
                    pkgs.udev
                  ]
                }
            '';

        runtimeWebkit =
          let
            python = pkgs.python3.withPackages (ps: [ ps.pygobject3 ]);
          in
          pkgs.stdenvNoCC.mkDerivation {
            pname = "aperture-webkit";
            inherit (pkgs.webkitgtk_6_0) version;
            dontUnpack = true;
            nativeBuildInputs = [
              pkgs.gobject-introspection
              pkgs.glib.dev
              pkgs.wrapGAppsHook4
            ];
            buildInputs = gstPlugins ++ [
              pkgs.gst_all_1.gst-libav
              pkgs.glib-networking
              pkgs.gsettings-desktop-schemas
              pkgs.gtk4
              pkgs.webkitgtk_6_0
            ];
            installPhase = ''
              install -Dm644 ${./crates/runner/webkit.py} $out/share/aperture/webkit.py
              bash ${./nix/webkit-inspector.sh} \
                ${pkgs.webkitgtk_6_0}/lib/libwebkitgtk-6.0.so.4 $out/share/aperture/inspector
            '';
            dontWrapGApps = true;
            preFixup = ''
              makeWrapper ${python}/bin/python3 $out/bin/webkit \
                --add-flags "-s $out/share/aperture/webkit.py" \
                ${browserAppearance} \
                --prefix XDG_DATA_DIRS : ${pkgs.adwaita-icon-theme}/share \
                "''${gappsWrapperArgs[@]}"
            '';
          };

        # ffmpeg for the recording edits. The headless package has libx264 and libass; fontconfig is
        # pointed at the session's fonts for the captions.
        runtimeFfmpeg =
          pkgs.runCommand "aperture-ffmpeg-${pkgs.ffmpeg-headless.version}"
            {
              nativeBuildInputs = [ pkgs.makeWrapper ];
            }
            ''
              mkdir -p $out/bin
              makeWrapper ${lib.getBin pkgs.ffmpeg-headless}/bin/ffmpeg $out/bin/ffmpeg \
                --set FONTCONFIG_FILE ${browserFontsConf}
            '';

        # Fails the build when the packaged ffmpeg cannot do what the recording edits ask of it.
        ffmpegFeatureCheck =
          pkgs.runCommand "aperture-ffmpeg-features"
            {
              nativeBuildInputs = [ runtimeFfmpeg pkgs.fontconfig ];
            }
            ''
              export HOME=$TMPDIR
              encoders=$(ffmpeg -hide_banner -encoders)
              grep -qw libx264 <<<"$encoders" || { echo "ffmpeg lacks libx264" >&2; exit 1; }
              grep -qw aac <<<"$encoders" || { echo "ffmpeg lacks aac" >&2; exit 1; }
              filters=$(ffmpeg -hide_banner -filters)
              for filter in ass perspective select setpts fps aselect asetpts aresample trim pad setsar interleave; do
                grep -Eq "^ [A-Z.]+ +$filter +" <<<"$filters" || { echo "ffmpeg lacks the $filter filter" >&2; exit 1; }
              done
              export FONTCONFIG_FILE=${browserFontsConf}
              font=$(fc-match -f '%{file}' 'Noto Sans')
              case "$font" in
                ${pkgs.noto-fonts}/*) ;;
                *) echo "Noto Sans is not a bundled font: $font" >&2; exit 1 ;;
              esac
              # White caption pixels on a black frame prove the ASS filter actually renders text.
              printf '[Script Info]\nPlayResX: 320\nPlayResY: 240\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, Alignment\nStyle: Default,Noto Sans,20,&H00FFFFFF,2\n\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.00,0:00:01.00,Default,Hello\n' > c.ass
              ffmpeg -hide_banner -loglevel error -f lavfi -i color=black:s=320x240:r=10:d=1 -vf ass=c.ass -c:v libx264 out.mp4
              [ -s out.mp4 ]
              ffmpeg -hide_banner -loglevel error -i out.mp4 -frames:v 1 -pix_fmt rgb24 -f rawvideo caption.rgb
              [ "$(wc -c < caption.rgb)" -eq 230400 ]
              pixels=$(od -An -tu1 -v caption.rgb | awk '{ for (i=1; i<=NF; i++) if ($i > 128) n++ } END { print n+0 }')
              [ "$pixels" -gt 100 ] || { echo "the caption did not produce visible text" >&2; exit 1; }
              touch $out
            '';

        gstPlugins = [
          pkgs.gst_all_1.gstreamer
          pkgs.gst_all_1.gst-plugins-base
          pkgs.gst_all_1.gst-plugins-good # matroskamux
          # h264parse, nvcodec, va, openh264. Until GStreamer 1.28.10 NVENC's H.264 does not say
          # that no frame is reordered, and browsers' hardware decoders then hold several back.
          (pkgs.gst_all_1.gst-plugins-bad.overrideAttrs (old: {
            patches = old.patches ++ [
              (pkgs.fetchpatch {
                url = "https://github.com/GStreamer/gstreamer/commit/089dd516f3cb54935bd4cf2d0893a24d71474a06.patch";
                relative = "subprojects/gst-plugins-bad";
                hash = "sha256-TEP1lvgX7HLgPUNK2TvXciLJjpuSAGk8Ngl9kIzu3FI=";
              })
            ];
          }))
          pkgs.gst_all_1.gst-plugins-ugly # x264enc
        ];

        version = (lib.importTOML ./Cargo.toml).workspace.package.version;
        # The commit this is built from, which the programs and the control plane say beside
        # their version. A build in CI writes `.commit` before the version, which changes the
        # tree; elsewhere the flake's own revision tells, with `-dirty` for a tree with
        # changes, and nothing for a source that is no repository's. It goes into the
        # wrappers alone: in what is compiled, every commit would build it all again.
        commit =
          if builtins.pathExists ./.commit then
            lib.trim (builtins.readFile ./.commit)
          else
            self.rev or self.dirtyRev or "";
        # What the console and the control plane are built of. The programs'
        # crates and the protocol are not: what is generated from the protocol is kept beside
        # what uses it, and a change of a crate builds neither again.
        src = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./apps
            ./packages
            # A member of the workspace, so the lockfile names it; its checks are not built.
            ./e2e/package.json
            # Another: what CI and a release run, which nothing installed has in it.
            ./tools/package.json
            # Another: the extension for a browser of someone's own, which no program has in it.
            ./extensions/aperture-companion/package.json
            # The skill the control plane serves over MCP is built into it.
            ./skills
            ./package.json
            ./pnpm-lock.yaml
            ./pnpm-workspace.yaml
            ./patches
            ./tsconfig.base.json
            ./vite.config.ts
          ];
        };

        # What the programs alone are built of: a change of the console or the control plane
        # builds none of them again.
        programsSrc = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./Cargo.toml
            ./Cargo.lock
            ./buf.yaml
            ./crates
            ./proto
          ];
        };

        # What the page that shows a session is built of. The programs take that page into
        # themselves, so whatever is here builds them again: the console, the control plane
        # and the checks are not. Every member's manifest is, as the lockfile names them all.
        workbenchSrc =
          let
            manifests = lib.fileset.fileFilter (file: file.name == "package.json");
          in
          lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./package.json
              ./pnpm-lock.yaml
              ./pnpm-workspace.yaml
              ./patches
              ./tsconfig.base.json
              ./vite.config.ts
              (manifests ./apps)
              (manifests ./packages)
              (lib.fileset.intersection (lib.fileset.maybeMissing ./extensions) (manifests ./.))
              ./e2e/package.json
              ./tools/package.json
              ./apps/workbench
              ./packages/session-client
              ./packages/session-react
              ./packages/ui
              ./packages/workbench-core
              ./packages/shared
            ];
          };

        workspacePnpmDeps = pkgs.fetchPnpmDeps {
          pname = "aperture-workspace";
          inherit version src;
          pnpm = pnpmLatest;
          fetcherVersion = 4;
          hash = "sha256-eMA50g8jO6UWx5BVWhlU5vdUzPAaAxDbKhnJKS2rz0c=";
        };

        # The page that shows a session: one HTML file with everything it needs in it, which the
        # gateway takes into the programs.
        workbench = pkgs.stdenvNoCC.mkDerivation {
          pname = "aperture-workbench";
          inherit version;
          src = workbenchSrc;
          pnpmDeps = workspacePnpmDeps;
          nativeBuildInputs = [
            nodeRuntime
            pnpmLatest
            pkgs.pnpmConfigHook
          ];
          env.CI = "true";
          buildPhase = ''
            runHook preBuild
            # pnpm 11 shims use `command -p`, which finds nothing in the sandbox.
            find . -path '*/node_modules/.bin/*' -type f -exec sed -i 's/command -p //g' {} +
            pnpm --filter @aperture-browser/workbench build
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            install -Dm644 apps/workbench/dist/index.html $out/index.html
            runHook postInstall
          '';
        };

        # The console as a directory of static files, for whatever serves it.
        console = pkgs.stdenvNoCC.mkDerivation {
          pname = "aperture-console";
          inherit version src;
          pnpmDeps = workspacePnpmDeps;
          nativeBuildInputs = [
            nodeRuntime
            pnpmLatest
            pkgs.pnpmConfigHook
          ];
          env.CI = "true";
          buildPhase = ''
            runHook preBuild
            find . -path '*/node_modules/.bin/*' -type f -exec sed -i 's/command -p //g' {} +
            pnpm --filter @aperture-browser/console build
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            cp -r apps/console/dist $out
            runHook postInstall
          '';
        };

        # The control plane: one file of this workspace's own code, beside what it takes
        # from the registry, which is left as pnpm lays it out.
        controlUnwrapped = pkgs.stdenvNoCC.mkDerivation {
          pname = "aperture-control";
          inherit version src;
          pnpmDeps = workspacePnpmDeps;
          nativeBuildInputs = [
            nodeRuntime
            pnpmLatest
            pkgs.pnpmConfigHook
            pkgs.makeWrapper
          ];
          env.CI = "true";
          buildPhase = ''
            runHook preBuild
            find . -path '*/node_modules/.bin/*' -type f -exec sed -i 's/command -p //g' {} +
            pnpm --filter @aperture-browser/control build
            # What only builds and checks it is not what runs it.
            pnpm install --offline --frozen-lockfile --prod --filter @aperture-browser/control
            runHook postBuild
          '';
          installPhase = ''
            runHook preInstall
            lib=$out/lib/aperture-control
            mkdir -p $lib/apps/control
            cp -r node_modules $lib/node_modules
            cp -r apps/control/node_modules apps/control/dist apps/control/package.json $lib/apps/control/
            makeWrapper ${lib.getExe nodeRuntime} $out/bin/aperture-control \
              --add-flags --enable-source-maps \
              --add-flags $lib/apps/control/dist/main.mjs \
              --set-default APERTURE_CONTROL_CONSOLE_DIR ${console}
            runHook postInstall
          '';
          # The links pnpm makes to packages of the workspace that were left out lead nowhere.
          dontCheckForBrokenSymlinks = true;
          meta.mainProgram = "aperture-control";
        };

        # The control plane with the commit it says it was built from, which is apart from
        # what is built: a commit that changes nothing of it builds none of it again.
        control =
          pkgs.runCommand "aperture-control-${version}"
            {
              nativeBuildInputs = [ pkgs.makeWrapper ];
              passthru.pnpmDeps = workspacePnpmDeps;
              meta.mainProgram = "aperture-control";
            }
            ''
              makeWrapper ${lib.getExe controlUnwrapped} $out/bin/aperture-control \
                --set APERTURE_COMMIT ${lib.escapeShellArg commit}
            '';

        sessionLibraries = [
          pkgs.libxkbcommon
          pkgs.pixman
          pkgs.openssl
          pkgs.gst_all_1.gstreamer
          pkgs.gst_all_1.gst-plugins-base
          pkgs.libglvnd
          pkgs.libgbm
        ];

        # Workspace crate versions change on nightly, preview and release builds; normalizing
        # them to 0.0.0 here keeps vendoring and dependency compilation cacheable across versions.
        workspaceCrateNames = map (
          crate: (lib.importTOML (./crates + "/${crate}/Cargo.toml")).package.name
        ) (lib.attrNames (builtins.readDir ./crates));

        depsCargoLockText =
          let
            sections = lib.splitString "\n[[package]]\n" (builtins.readFile ./Cargo.lock);
            workspaceHeaders = map (crate: "name = \"${crate}\"") workspaceCrateNames;
            normalizeSection =
              section:
              let
                lines = lib.splitString "\n" section;
                name = lib.head lines;
              in
              if
                lib.elem name workspaceHeaders
                && lib.length lines > 1
                && lib.hasPrefix "version = " (lib.elemAt lines 1)
              then
                lib.concatStringsSep "\n" (
                  [
                    name
                    "version = \"0.0.0\""
                  ]
                  ++ lib.drop 2 lines
                )
              else
                section;
          in
          lib.concatStringsSep "\n[[package]]\n" (
            [ (lib.head sections) ] ++ map normalizeSection (lib.tail sections)
          );

        # What decides which crates the programs are made of beside their own: each manifest,
        # and which targets a crate has, told by the files they begin at. Cargo.lock and the
        # workspace version are supplied separately in normalized form.
        programsDependenciesSrc = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions (
            [ ./Cargo.toml ]
            ++ lib.concatMap (
              crate:
              let
                at = file: lib.fileset.maybeMissing (./crates + "/${crate}/${file}");
              in
              [
                (at "Cargo.toml")
                (at "src/lib.rs")
                (at "src/main.rs")
                (at "src/bin")
              ]
            ) (lib.attrNames (builtins.readDir ./crates))
          );
        };

        programsVendor = craneLib.vendorCargoDeps {
          cargoLockContents = depsCargoLockText;
          # With a hash, a git dependency is fetched when it is built, and comes from a
          # binary cache like any other path. Without one, crane fetches it with
          # builtins.fetchGit as the flake is evaluated, which needs git and the network
          # on every machine that evaluates a configuration taking these packages.
          outputHashes = {
            "git+https://github.com/anomalyco/browse?rev=e65486d95cff47ce8e9ac264aff6e89045cbf1da#e65486d95cff47ce8e9ac264aff6e89045cbf1da" =
              "sha256-pWARYbeOSxqMENiM6oErx3ard4wwbpgR9vVRzpCbDjg=";
            "git+https://github.com/anomalyco/psychoscript?rev=0dec2e3196072e559439b90e69416b3b641874e3#0dec2e3196072e559439b90e69416b3b641874e3" =
              "sha256-/hzEAuHe0J138OzQ3Eu1Jr8J+BJdUi1Mwdd0KofnAgo=";
          };
          # Crane runs cargo package on every crate in the checkout, including this vendored one.
          overrideVendorGitCheckout =
            packages: checkout:
            if lib.any (package: package.name == "psychoscript") packages then
              checkout.overrideAttrs { postPatch = "rm rust/vendor/wgpu-hal/Cargo.toml.orig"; }
            else
              checkout;
        };

        programsBuild = {
          pname = "aperture-unwrapped";
          inherit version;
          cargoVendorDir = programsVendor;
          strictDeps = true;
          # buf is run by the programs' own build scripts alone. It is here for the
          # dependencies as well, so that both are built with one environment and cargo
          # takes what the first built for what the second needs.
          nativeBuildInputs = [
            pkgs.pkg-config
            pkgs.buf
          ];
          buildInputs = sessionLibraries;
          doCheck = false;
        };

        # Every crate the programs take from elsewhere, built: most of what building the
        # programs is, and the same until the lockfile, a manifest or the toolchain changes.
        programsDependenciesDummySrc = craneLib.mkDummySrc {
          src = programsDependenciesSrc;
          cargoLock = pkgs.writeText "Cargo.lock" depsCargoLockText;
          cleanCargoTomlFilter =
            path: path != [ "workspace" "package" "version" ] && craneLib.filters.cargoTomlDefault path;
          extraDummyScript = ''
            sed -i '/^\[workspace\.package\]$/a version = "0.0.0"' $out/Cargo.toml
          '';
        };

        programsDependencies = craneLib.buildDepsOnly (
          programsBuild
          // {
            version = "0.0.0";
            dummySrc = programsDependenciesDummySrc;
            # `cargo check` leaves nothing that `cargo build` takes.
            cargoCheckCommand = "true";
          }
        );

        # The programs as cargo builds them, which find nothing of what they run by themselves.
        apertureUnwrapped = craneLib.buildPackage (
          programsBuild
          // {
            src = programsSrc;
            cargoArtifacts = programsDependencies;
            # Each program says what crates it was made of, to whoever audits it.
            nativeBuildInputs = programsBuild.nativeBuildInputs ++ [ pkgs.cargo-auditable ];
            cargoBuildCommand = "cargo auditable build --release";
            # Of the programs alone: the dependencies are not built again for a change of the page.
            env.APERTURE_WORKBENCH = "${workbench}/index.html";
            preBuild = ''
              # buf keeps a cache in the home directory.
              export HOME=$TMPDIR
            '';
          }
        );

        # What the runner runs but the browser, for its wrapper.
        runnerTools = [
          "--set-default"
          "APERTURE_BWRAP"
          (lib.getExe pkgs.bubblewrap)
          "--set-default"
          "APERTURE_PASTA"
          (lib.getExe' pkgs.passt "pasta")
          "--set-default"
          "APERTURE_FFMPEG"
          (lib.getExe' runtimeFfmpeg "ffmpeg")
          "--set-default"
          "APERTURE_CURSOR_THEME"
          "${browserCursorPath}/default"
          "--set-default"
          "FONTCONFIG_FILE"
          "${browserFontsConf}"
          "--set-default"
          "APERTURE_GST_PLUGIN_PATH"
          (lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" gstPlugins)
          "--set"
          "APERTURE_COMMIT"
          commit
          "--prefix"
          "LD_LIBRARY_PATH"
          ":"
          # libEGL is found when the compositor starts; vendor drivers come from the system.
          (lib.makeLibraryPath [
            pkgs.libglvnd
            pkgs.libgbm
          ])
        ];

        # The VM mounts Chromium from a separate disk, and runs no other engine.
        wrapSession =
          {
            bin,
            program,
            vm ? false,
          }:
          let
            chromium = if vm then "/bin/chromium" else lib.getExe' runtimeChromium "chromium";
            otherEngines = lib.optionals (!vm) [
              "--set-default"
              "APERTURE_FIREFOX"
              (lib.getExe' runtimeFirefox "firefox")
              "--set-default"
              "APERTURE_WEBKIT"
              (lib.getExe' runtimeWebkit "webkit")
              "--set-default"
              "APERTURE_CERTUTIL"
              (lib.getExe' pkgs.nssTools "certutil")
            ];
          in
          ''
            makeWrapper ${bin}/${program} $out/bin/${program} \
              ${lib.escapeShellArgs runnerTools} \
              --set-default APERTURE_TAR ${lib.getExe pkgs.gnutar} \
              --set-default APERTURE_ZSTD ${lib.getExe pkgs.zstd} \
              --set-default APERTURE_CHROMIUM ${chromium} ${lib.escapeShellArgs otherEngines}
          '';

        # The programs with what they run: the browser and its sandbox, ffmpeg, pasta, the
        # encoders. Each is still named by its option or its variable where another is wanted.
        aperture =
          pkgs.runCommand "aperture-${version}"
            {
              nativeBuildInputs = [ pkgs.makeWrapper ];
              meta.mainProgram = "aperture-runner";
            }
            ''
              mkdir -p $out/bin
              for program in aperture-runner aperture-executor; do
                ${wrapSession {
                  bin = "${apertureUnwrapped}/bin";
                  program = "$program";
                }}
              done
              ln -s ${apertureUnwrapped}/bin/aperture $out/bin/aperture
            '';

        # How a release's files name the machine they are for.
        arch =
          {
            x86_64-linux = "amd64";
            aarch64-linux = "arm64";
          }
          .${system};

        # What `roots` are and all they take, as the Nix store they are in, with `files`
        # beside it: a `.tar.zst` of a release, which runs on a Linux with no Nix.
        storeBundle =
          {
            name,
            roots,
            files,
          }:
          pkgs.runCommand "${name}.tar.zst"
            {
              nativeBuildInputs = [ pkgs.zstd ];
              closure = pkgs.closureInfo { rootPaths = roots; };
            }
            ''
              mkdir -p bundle/nix/store
              ${files}
              # Stream store paths directly into tar without copying gigabytes into a staging dir.
              sed 's|^/|./|' $closure/store-paths | LC_ALL=C sort > store-paths
              # Writable once it is unpacked, for whoever deletes it then.
              tar --create --sort=name --mtime=@1 \
                --owner=0 --group=0 --numeric-owner --mode=u+w \
                --directory bundle . \
                --directory / --files-from store-paths \
                | zstd --threads=0 -6 > $out
            '';

        # The runner as a release has it, for `aperture run`: its programs and what they
        # run but the browser, which it downloads itself. `bin/aperture-runner` runs them.
        runnerBundle =
          let
            runner =
              pkgs.runCommand "aperture-runner-${version}" { nativeBuildInputs = [ pkgs.makeWrapper ]; }
                ''
                  mkdir -p $out/bin
                  # A GPU's drivers are the machine's, built against its own C library and
                  # not this one: sessions draw on the CPU.
                  # Replacing /nix/store breaks host CA symlinks into the host store (such as
                  # on NixOS), so fall back to the bundled CA bundle when none is readable.
                  makeWrapper ${apertureUnwrapped}/bin/aperture-runner $out/bin/aperture-runner \
                    ${lib.escapeShellArgs runnerTools} \
                    --set-default APERTURE_NO_GPU true \
                    --run 'if [ -n "''${SSL_CERT_FILE:-}" ]; then [ -r "$SSL_CERT_FILE" ] || export SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt; elif [ ! -r /etc/ssl/certs/ca-certificates.crt ] && [ ! -r /etc/pki/tls/certs/ca-bundle.crt ] && [ ! -r /etc/ssl/ca-bundle.pem ] && [ ! -r /etc/ssl/cert.pem ]; then export SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt; fi'
                '';
            bwrap = pkgs.closureInfo { rootPaths = [ pkgs.bubblewrap ]; };
          in
          storeBundle {
            name = "aperture-runner-${version}-linux-${arch}";
            roots = [ runner ];
            files = ''
              libraryPath=$(
                while read -r path; do
                  if [ -d "$path/lib" ]; then printf '%s' "\$here$path/lib:"; fi
                done < ${bwrap}/store-paths
              )
              mkdir bundle/bin
              substitute ${./nix/runner-launcher.sh} bundle/bin/aperture-runner \
                --subst-var-by runner ${runner}/bin/aperture-runner \
                --subst-var-by loader ${pkgs.stdenv.cc.bintools.dynamicLinker} \
                --subst-var-by bwrap ${lib.getExe pkgs.bubblewrap} \
                --subst-var libraryPath
              chmod +x bundle/bin/aperture-runner
            '';
          };

        # Each browser is downloaded on its own. Its engine's version keys the cache;
        # `tools` renames the archive for a release.
        browserBundle = engine: runtime: tools:
          let
            programs = tools // { ${engine} = runtime; };
          in
          storeBundle {
            name = "${runtime.name}-linux-${arch}";
            roots = lib.attrValues programs;
            files = lib.concatStrings (lib.mapAttrsToList (name: package: ''
              echo ${lib.getExe' package name} > bundle/${name}
            '') programs);
          };

        # Intel's and AMD's drivers for a session's container, which has none of the
        # machine's. Nixpkgs' Mesa takes 1 GiB with all its drivers and LLVM; these two need
        # neither, and the compilers Mesa builds itself with come from Nixpkgs' own build.
        containerMesa =
          (pkgs.mesa.override {
            galliumDrivers = [
              "iris"
              "radeonsi"
            ];
            vulkanDrivers = [ ];
            vulkanLayers = [ ];
            withValgrind = false;
          }).overrideAttrs
            (old: {
              outputs = [ "out" ];
              mesonFlags =
                lib.filter (
                  flag:
                  !lib.any (option: lib.hasPrefix "-D${option}=" flag) [
                    "tools"
                    "install-mesa-clc"
                    "install-precomp-compiler"
                    "gallium-rusticl"
                    "teflon"
                  ]
                ) old.mesonFlags
                ++ [
                  "-Dllvm=disabled"
                  "-Damd-use-llvm=false"
                  "-Dgallium-rusticl=false"
                  "-Dteflon=false"
                  "-Dmesa-clc=system"
                  "-Dprecomp-compiler=system"
                ];
              nativeBuildInputs = old.nativeBuildInputs ++ [ pkgs.mesa.cross_tools ];
              postInstall = "";
              postFixup = ''
                for js in $out/share/glvnd/egl_vendor.d/*.json; do
                  substituteInPlace "$js" --replace-fail '"libEGL_' '"'"$out/lib/libEGL_"
                done
                rm -f $out/lib/pkgconfig/dri.pc
                for header in ${toString pkgs.mesa-gl-headers.headers}; do
                  rm -f $out/$header
                done
                find $out -type d -empty -delete
              '';
            });

        # Where a session's container has its GPU drivers: where NixOS has them, which the
        # libraries that load them look in by default.
        containerDrivers = pkgs.buildEnv {
          name = "aperture-container-drivers";
          paths = [ containerMesa ] ++ lib.optional pkgs.stdenv.hostPlatform.isx86_64 pkgs.intel-media-driver;
        };

        # Where a container runtime puts NVIDIA's libraries (CDI), as the machine has them,
        # by distribution. The image has nothing of its own there.
        containerNvidiaLibraries =
          let
            multiarch = "/usr/lib/${pkgs.stdenv.hostPlatform.parsed.cpu.name}-linux-gnu";
          in
          [
            multiarch
            "/usr/lib64"
            "/usr/lib"
          ];

        sessionBase = [
          pkgs.dockerTools.fakeNss
          pkgs.dockerTools.caCertificates
        ];

        # One session in a container: `aperture-runner serve`, with its directory at /data.
        # Its browser is sandboxed inside the container, with a /proc of its own, which a
        # container runtime does not let it mount over the one it masks: under podman it
        # runs with `--security-opt unmask=ALL`. A browser with a network of its own takes
        # `--device /dev/net/tun` as well.
        container = pkgs.dockerTools.streamLayeredImage {
          name = "aperture-session";
          tag = version;
          contents = [ aperture ] ++ sessionBase;
          extraCommands = ''
            mkdir -p data tmp run
            chmod 1777 tmp
            ln -s ${containerDrivers} run/opengl-driver
          '';
          config = {
            Entrypoint = [
              (lib.getExe aperture)
              "serve"
            ];
            Env =
              let
                libraries = lib.concatStringsSep ":" containerNvidiaLibraries;
              in
              [
                "APERTURE_DATA=/data"
                "APERTURE_LISTEN=0.0.0.0:7900"
                "APERTURE_RUNTIME_DIR=/run/aperture"
                # This C library reads no cache of the machine's, where a container
                # runtime would tell where it put NVIDIA's.
                "LD_LIBRARY_PATH=${libraries}"
                "APERTURE_GPU_LIBRARY_PATH=${libraries}"
                "GBM_BACKENDS_PATH=${
                  lib.concatMapStringsSep ":" (dir: "${dir}/gbm") (
                    [ "/run/opengl-driver/lib" ] ++ containerNvidiaLibraries
                  )
                }"
              ];
            ExposedPorts."7900/tcp" = { };
            Volumes."/data" = { };
            Labels = imageLabels;
          };
        };

        # The secrets the parts of a deployment share, made in the directory it is given.
        # Made once: what is there stays, since what was sealed and signed with it is
        # still read.
        keys = pkgs.writeShellApplication {
          name = "aperture-keys";
          runtimeInputs = [
            pkgs.coreutils
            pkgs.openssl
          ];
          text = ''
            umask 077
            cd "''${1:?usage: aperture-keys DIRECTORY}"

            secret() { openssl rand -base64 32 | tr -d '\n=' | tr '+/' '-_'; }
            made() {
              local file=$1
              shift
              if [ ! -s "$file" ]; then
                "$@" > "$file.new"
                mv "$file.new" "$file"
              fi
            }

            made master.key secret
            made bootstrap-token secret
            made registration-token secret
            made proxy-token secret
            made ticket.pem openssl genpkey -algorithm ed25519
            openssl pkey -in ticket.pem -pubout -out ticket.pub.pem
          '';
        };

        imageLabels = {
          # A registry shows an image under the repository its source label names.
          "org.opencontainers.image.source" = "https://github.com/tarik02/aperture";
          "org.opencontainers.image.version" = version;
          "org.opencontainers.image.revision" = commit;
          "org.opencontainers.image.licenses" = "MIT";
        };

        # A node in a container: the executor, with its sessions below /data. Each
        # session's browser is sandboxed as in the session's image, and asks the same of
        # whatever runs the container.
        nodeImage = pkgs.dockerTools.streamLayeredImage {
          name = "aperture-node";
          tag = version;
          contents = [
            aperture
            pkgs.dockerTools.fakeNss
            # The executor trusts whom the system does when it speaks to a control plane.
            pkgs.dockerTools.caCertificates
          ];
          extraCommands = ''
            mkdir -p data tmp run
            chmod 1777 tmp
          '';
          config = {
            Entrypoint = [ (lib.getExe' aperture "aperture-executor") ];
            Env = [
              "HOME=/data"
              "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt"
              "APERTURE_DATA_DIR=/data"
              "APERTURE_LISTEN=0.0.0.0:7900"
              "APERTURE_RUNTIME_DIR=/run/aperture"
            ];
            ExposedPorts."7900/tcp" = { };
            Volumes."/data" = { };
            Labels = imageLabels;
          };
        };

        # The control plane in a container, with the console it serves. `aperture-keys` is
        # in it as well, for whoever has the deployment's secrets made beside it.
        controlImage = pkgs.dockerTools.streamLayeredImage {
          name = "aperture-control";
          tag = version;
          contents = [
            control
            keys
            # Its health is asked with the runtime it has: the image has no shell.
            nodeRuntime
            pkgs.dockerTools.fakeNss
            pkgs.dockerTools.caCertificates
          ];
          extraCommands = ''
            mkdir -p tmp
            chmod 1777 tmp
          '';
          config = {
            Entrypoint = [ (lib.getExe control) ];
            Env = [
              "APERTURE_CONTROL_LISTEN_HOST=0.0.0.0"
              "APERTURE_CONTROL_LISTEN_PORT=7800"
              "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt"
            ];
            ExposedPorts."7800/tcp" = { };
            Labels = imageLabels;
          };
        };
        ciPackages = [
          pkgs.cargo
          pkgs.rustc
          pkgs.clippy
          pkgs.rustfmt
          pkgs.buf
          pkgs.pkg-config
          nodeRuntime
          pnpmLatest
        ];
      in
      {
        devShells = {
          default = pkgs.mkShell {
            packages = ciPackages ++ [
              pkgs.rust-analyzer
              pkgs.postgresql
              pkgs.traefik
              pkgs.dex-oidc
            ];
            buildInputs = sessionLibraries;
            # libEGL is found when the compositor starts; vendor drivers come from the system.
            LD_LIBRARY_PATH = lib.makeLibraryPath [
              pkgs.libglvnd
              pkgs.libgbm
            ];
            APERTURE_BWRAP = lib.getExe pkgs.bubblewrap;
            APERTURE_PASTA = lib.getExe' pkgs.passt "pasta";
            APERTURE_TAR = lib.getExe pkgs.gnutar;
            APERTURE_ZSTD = lib.getExe pkgs.zstd;
            APERTURE_CHROMIUM = lib.getExe' runtimeChromium "chromium";
            APERTURE_FIREFOX = lib.getExe' runtimeFirefox "firefox";
            APERTURE_WEBKIT = lib.getExe' runtimeWebkit "webkit";
            APERTURE_CERTUTIL = lib.getExe' pkgs.nssTools "certutil";
            APERTURE_FFMPEG = lib.getExe' runtimeFfmpeg "ffmpeg";
            APERTURE_CURSOR_THEME = "${browserCursorPath}/default";
            APERTURE_GST_PLUGIN_PATH = lib.makeSearchPathOutput "lib" "lib/gstreamer-1.0" gstPlugins;
          };

          ci = pkgs.mkShell {
            packages = ciPackages;
            buildInputs = sessionLibraries;
            LD_LIBRARY_PATH = lib.makeLibraryPath [
              pkgs.libglvnd
              pkgs.libgbm
            ];
          };
        };

        packages = {
          default = aperture;
          inherit aperture container;
          aperture-vm-session = pkgs.runCommand "aperture-vm-session" { } ''
            mkdir -p $out/bin $out/etc
            for package in ${lib.escapeShellArgs sessionBase}; do
              cp -r "$package/etc/." $out/etc/
              chmod u+w $out/etc
            done
            ln -s ${lib.getExe' runtimeChromium "chromium"} $out/bin/chromium
          '';
          aperture-vm-runner =
            pkgs.runCommand "aperture-vm-runner-${version}" { nativeBuildInputs = [ pkgs.makeWrapper ]; }
              ''
                mkdir -p $out/bin $out/libexec
                cp ${apertureUnwrapped}/bin/aperture-{executor,runner,browser-shim,native-host} $out/libexec/
                ${wrapSession {
                  bin = "$out/libexec";
                  program = "aperture-executor";
                  vm = true;
                }}
              '';
          aperture-unwrapped = apertureUnwrapped;
          aperture-dependencies = programsDependencies;
          aperture-workbench = workbench;
          aperture-console = console;
          aperture-control = control;
          aperture-keys = keys;
          node-image = nodeImage;
          control-image = controlImage;
          # Named so checks.yml puts it in the cache: its Mesa is compiled wherever it is not.
          aperture-container-drivers = containerDrivers;
          aperture-chromium = runtimeChromium;
          aperture-firefox = runtimeFirefox;
          aperture-webkit = runtimeWebkit;
          aperture-ffmpeg = runtimeFfmpeg;
          runner-bundle = runnerBundle;
          chromium-bundle = browserBundle "chromium" runtimeChromium { };
          firefox-bundle = browserBundle "firefox" runtimeFirefox { certutil = pkgs.nssTools; };
          webkit-bundle = browserBundle "webkit" runtimeWebkit { };
        };

        checks = {
          aperture-ffmpeg-features = ffmpegFeatureCheck;
          # One machine with everything on it, set up by the modules alone.
          deployment = pkgs.testers.runNixOSTest (import ./nix/tests/deployment.nix { inherit self; });
        };
      }
    )
    // {
      nixosModules = import ./nix/modules { inherit self; };
    };
}
