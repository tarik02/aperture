# WebRTC's native half looks its classes up by their names.
-keep class livekit.org.webrtc.** { *; }
-keep class livekit.org.jni_zero.** { *; }
-dontwarn livekit.org.jni_zero.JniZeroJni
