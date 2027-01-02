{
  # The revision that Aperture's own flake.lock has: Mesa 26.3.3, as in its amd64 guest.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/c4761e97a7a1219b83355ea42658cecc5f6d9b40";

  outputs =
    { self, nixpkgs }:
    let
      build = system: rec {
      pkgs = nixpkgs.legacyPackages.${system};
      gst = with pkgs.gst_all_1; [
        gstreamer
        gst-plugins-base
        gst-plugins-good
        gst-plugins-bad
        gst-plugins-ugly
      ];
      bench = pkgs.stdenv.mkDerivation {
        name = "vaapi-bench";
        src = ./bench.c;
        dontUnpack = true;
        nativeBuildInputs = [ pkgs.pkg-config pkgs.makeWrapper ];
        buildInputs = gst ++ [ pkgs.libgbm pkgs.libglvnd pkgs.libdrm ];
        buildPhase = ''
          $CC -O2 -Wall $src -o bench $(pkg-config --cflags --libs gstreamer-app-1.0 \
            gstreamer-video-1.0 gstreamer-allocators-1.0 gbm egl glesv2 libdrm) -lm
        '';
        installPhase = ''
          install -D bench $out/bin/vaapi-bench
          wrapProgram $out/bin/vaapi-bench --prefix GST_PLUGIN_SYSTEM_PATH_1_0 : \
            ${pkgs.lib.makeSearchPath "lib/gstreamer-1.0" (map (p: p.out or p) gst)}
        '';
      };
      renderer = pkgs.virglrenderer.overrideAttrs (old: {
        patches = (old.patches or [ ]) ++ [ ./virglrenderer-ihd.patch ];
      });
      # Only what the guest needs, as it has to be built.
      mesa =
        (pkgs.mesa.override {
          galliumDrivers = [ "virgl" "softpipe" ];
          vulkanDrivers = [ "virtio" ];
          vulkanLayers = [ ];
        }).overrideAttrs
          (old: {
            patches = (old.patches or [ ]) ++ [ ./mesa-guest.patch ];
          });
      shim = pkgs.runCommandCC "video-shim" { } ''
        mkdir -p $out/lib
        $CC -O2 -Wall -shared -fPIC -I${pkgs.virglrenderer}/include/virgl \
          ${./video-shim.c} -o $out/lib/video-shim.so
      '';
      guest-tools = pkgs.buildEnv {
        name = "guest-tools";
        paths = [ bench pkgs.libva-utils pkgs.ffmpeg-headless pkgs.strace pkgs.python3 ] ++ gst;
      };
      };
      inherit (build "x86_64-linux") pkgs gst bench renderer mesa shim;
      system = "x86_64-linux";
      guest = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [
          "${nixpkgs}/nixos/modules/virtualisation/qemu-vm.nix"
          {
            system.stateVersion = "26.11";
            networking.hostName = "vaapi-poc";
            documentation.enable = false;
            boot.kernelPackages = pkgs.linuxPackages_latest;
            hardware.graphics.enable = true;
            hardware.graphics.package = mesa;
            environment.systemPackages = [
              bench
              pkgs.libva-utils
              pkgs.strace
              pkgs.perf
              pkgs.ffmpeg-headless
            ] ++ gst;
            environment.sessionVariables.LIBVA_DRIVER_NAME = "virtio_gpu";
            environment.sessionVariables.GST_PLUGIN_SYSTEM_PATH_1_0 =
              pkgs.lib.makeSearchPath "lib/gstreamer-1.0" (map (p: p.out or p) gst);
            services.openssh.enable = true;
            services.openssh.settings.PermitRootLogin = "prohibit-password";
            users.users.root.openssh.authorizedKeys.keyFiles = [ ./key.pub ];
            virtualisation = {
              qemu.package = pkgs.qemu_kvm;
              memorySize = 6144;
              cores = 6;
              diskImage = null;
              writableStore = false;
              forwardPorts = [
                { from = "host"; host.address = "127.0.0.1"; host.port = 22395; guest.port = 22; }
              ];
              qemu.options = [
                "-vga none"
                "-display egl-headless,rendernode=/dev/dri/renderD128"
                "-device virtio-gpu-gl-pci,hostmem=4G,blob=on"
              ];
            };
          }
        ];
      };
    in
    {
      packages.${system} = {
        inherit bench shim renderer mesa;
        vm = guest.config.system.build.vm;
        host-tools = pkgs.buildEnv {
          name = "host-tools";
          paths = [ bench pkgs.libva-utils pkgs.ffmpeg-headless pkgs.perf pkgs.intel-gpu-tools pkgs.python3 ];
        };
        ihd = pkgs.intel-media-driver;
        guest-tools = (build "x86_64-linux").guest-tools;
      };
      # For the guest on a Mac, built inside it.
      packages.aarch64-linux = {
        inherit (build "aarch64-linux") mesa guest-tools;
      };
    };
}
