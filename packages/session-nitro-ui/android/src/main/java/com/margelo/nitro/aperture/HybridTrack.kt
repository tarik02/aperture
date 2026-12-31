package com.margelo.nitro.aperture

import livekit.org.webrtc.MediaStreamTrack
import livekit.org.webrtc.VideoSink
import livekit.org.webrtc.VideoTrack

class HybridTrack internal constructor(track: MediaStreamTrack) : HybridTrackSpec() {
  /** Only on the queue; none once the connection ended, which takes it along. */
  private var native: MediaStreamTrack? = track

  override val id: String = track.id()
  override val kind = if (track is VideoTrack) TrackKind.VIDEO else TrackKind.AUDIO

  override var isEnabled = true
    set(value) {
      field = value
      WebRtc.queue.execute { native?.setEnabled(value) }
    }

  internal fun show(sink: VideoSink) = WebRtc.queue.execute { (native as? VideoTrack)?.addSink(sink) }

  internal fun hide(sink: VideoSink) = WebRtc.queue.execute { (native as? VideoTrack)?.removeSink(sink) }

  internal fun end() {
    native = null
  }

  companion object : HybridTrackSpec.Companion
}
