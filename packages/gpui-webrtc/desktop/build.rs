use std::{env, fs, path::Path};

fn main() {
    rn_gpui_module_build::generate(&[
        "../src/NativeGpuiWebrtc.ts",
        "../src/GpuiVideoViewNativeComponent.ts",
    ]);
    place_library();
}

/// Puts the library `gpui-webrtc-prepare` made beside the app's program, where the app looks
/// for it and where what packages the app finds it.
fn place_library() {
    let name = match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => "libaperture_webrtc.dylib",
        Ok("windows") => "aperture_webrtc.dll",
        _ => "libaperture_webrtc.so",
    };
    let made = Path::new("lib").join(name);
    println!("cargo:rerun-if-changed={}", made.display());
    assert!(
        made.exists(),
        "{} is not there: run `npx gpui-webrtc-prepare` first",
        made.display()
    );
    let out = env::var("OUT_DIR").expect("set by Cargo");
    let build = Path::new(&out)
        .ancestors()
        .find(|folder| folder.file_name().is_some_and(|name| name == "build"))
        .expect("a build script's folder is below `build`");
    let beside = build.with_file_name(name);
    // Replaced and not written over: an app that runs has the one before.
    let _ = fs::remove_file(&beside);
    fs::copy(&made, &beside)
        .unwrap_or_else(|err| panic!("failed to write {}: {err}", beside.display()));
}
