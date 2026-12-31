package com.margelo.nitro.aperture

import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridVideoView
private constructor(private val frames: FrameView, override val nativeState: ViewState) :
  HybridVideoViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
  }

  override fun setTrack(track: HybridTrackSpec?) {
    frames.track = track as? HybridTrack
  }

  companion object : HybridVideoViewSpec.Companion {
    override fun constructor(): HybridVideoView {
      val frames = FrameView(AndroidHost.context)
      return HybridVideoView(frames, ViewState(frames))
    }
  }
}
