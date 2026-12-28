fn main() {
    // A debug build knows where its own bundle is. A release build must not: the path would
    // name the machine that built it.
    #[cfg(debug_assertions)]
    if std::env::var_os("RN_GPUI_BUNDLE").is_none() {
        std::env::set_var("RN_GPUI_BUNDLE", env!("RN_GPUI_DEFAULT_BUNDLE"));
    }
    let config = react_native_gpui::DesktopAppConfig::from_env_with_defaults(
        env!("RN_GPUI_APP_NAME"),
        env!("RN_GPUI_APP_ID"),
    )
    .window_title("Aperture example")
    .window_size(1200.0, 860.0);

    react_native_gpui::run_with(config);
}
