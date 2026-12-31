module.exports = {
  dependency: {
    platforms: {
      desktop: {
        crate: "aperture-gpui-webrtc",
        hostComponents: [{ name: "GpuiVideoView" }],
      },
    },
  },
};
