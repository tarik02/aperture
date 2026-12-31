package com.margelo.nitro.aperture

import com.margelo.nitro.core.ArrayBuffer
import java.nio.ByteBuffer
import livekit.org.webrtc.DataChannel

class HybridChannel : HybridChannelSpec(), DataChannel.Observer {
  /** Only on the queue. */
  private var native: DataChannel? = null

  @Volatile
  override var isOpen = false
    private set

  internal fun begin(channel: DataChannel) {
    native = channel
    channel.registerObserver(this)
  }

  internal fun end() {
    isOpen = false
    native?.unregisterObserver()
    native?.dispose()
    native = null
  }

  override fun send(message: ArrayBuffer) {
    // JavaScript's memory is gone by the time the queue gets there.
    val bytes = message.toByteArray()
    WebRtc.queue.execute {
      if (isOpen) {
        native?.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
      }
    }
  }

  override fun onStateChange() {
    WebRtc.queue.execute { isOpen = native?.state() == DataChannel.State.OPEN }
  }

  override fun onBufferedAmountChange(before: Long) {}

  override fun onMessage(message: DataChannel.Buffer) {}

  companion object : HybridChannelSpec.Companion
}
