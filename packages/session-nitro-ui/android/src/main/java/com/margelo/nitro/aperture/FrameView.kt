package com.margelo.nitro.aperture

import android.content.Context
import livekit.org.webrtc.RendererCommon
import livekit.org.webrtc.SurfaceViewRenderer

/** Draws frames on a thread of its own, while it is in a window: turning the device takes it out of one. */
internal class FrameView(context: Context) : SurfaceViewRenderer(context) {
  var track: HybridTrack? = null
    set(value) {
      if (field === value) {
        return
      }
      field?.hide(this)
      field = value
      if (isAttachedToWindow) {
        value?.show(this)
      }
    }

  override fun onAttachedToWindow() {
    init(WebRtc.egl.eglBaseContext, null)
    // The view has the shape of the picture, but for a pixel or two.
    setScalingType(RendererCommon.ScalingType.SCALE_ASPECT_FILL)
    setEnableHardwareScaler(true)
    super.onAttachedToWindow()
    track?.show(this)
  }

  override fun onDetachedFromWindow() {
    track?.hide(this)
    super.onDetachedFromWindow()
    release()
  }
}
