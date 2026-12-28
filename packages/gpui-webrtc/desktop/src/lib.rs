//! WebRTC for apps that `react-native-gpui` draws: connections that receive video and
//! sound, by libwebrtc, and the view that shows the video. Neither the frames nor the sound
//! pass through JavaScript.

rn_gpui_module::include_specs!();

mod frames;
mod peers;
mod view;

/// Called by the app's autolink shim.
pub fn rn_gpui_register() {
    rn_gpui_module::register(native_gpui_webrtc_module::<peers::Peers>());
    react_native_gpui::host_component::register_component(gpui_video_view_component::<
        view::VideoView,
    >());
}
