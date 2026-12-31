package com.margelo.nitro.aperture

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.invoke
import com.margelo.nitro.renderer.AndroidHost
import livekit.org.webrtc.DataChannel
import livekit.org.webrtc.MediaConstraints
import livekit.org.webrtc.MediaStreamTrack
import livekit.org.webrtc.PeerConnection
import livekit.org.webrtc.PeerConnection.PeerConnectionState
import livekit.org.webrtc.RtpTransceiver
import livekit.org.webrtc.SessionDescription

class HybridPeer : HybridPeerSpec() {
  private val context = AndroidHost.context.applicationContext

  @Volatile
  override var state = PeerState.NEW
    private set

  @Volatile private var onState: Callback<(PeerState) -> Unit>? = null
  @Volatile private var onTrack: Callback<(HybridTrackSpec) -> Unit>? = null

  // Only on the queue.
  private var native: PeerConnection? = null
  private val tracks = mutableListOf<HybridTrack>()
  private val channels = mutableListOf<HybridChannel>()

  init {
    WebRtc.queue.execute {
      val configuration = PeerConnection.RTCConfiguration(emptyList())
      configuration.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
      val observer = PeerObserver(onState = ::became, onMedia = ::received)
      native = WebRtc.factory(context).createPeerConnection(configuration, observer)
    }
  }

  private fun became(next: PeerConnectionState) {
    val now = when (next) {
      PeerConnectionState.NEW -> PeerState.NEW
      PeerConnectionState.CONNECTING -> PeerState.CONNECTING
      PeerConnectionState.CONNECTED -> PeerState.CONNECTED
      PeerConnectionState.DISCONNECTED -> PeerState.DISCONNECTED
      PeerConnectionState.FAILED -> PeerState.FAILED
      PeerConnectionState.CLOSED -> PeerState.CLOSED
    }
    state = now
    onState?.invoke(now)
  }

  private fun received(media: MediaStreamTrack) {
    val track = HybridTrack(media)
    WebRtc.queue.execute {
      if (native == null) {
        track.end()
      } else {
        tracks.add(track)
      }
    }
    onTrack?.invoke(track)
  }

  override fun receive(kind: TrackKind) = WebRtc.queue.execute {
    val media = when (kind) {
      TrackKind.AUDIO -> MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO
      TrackKind.VIDEO -> MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO
    }
    val direction = RtpTransceiver.RtpTransceiverDirection.RECV_ONLY
    native?.addTransceiver(media, RtpTransceiver.RtpTransceiverInit(direction))
  }

  override fun openChannel(label: String, options: ChannelOptions): HybridChannelSpec {
    val channel = HybridChannel()
    val wanted = DataChannel.Init()
    wanted.ordered = options.ordered
    wanted.maxRetransmits = options.maxRetransmits?.toInt() ?: -1
    WebRtc.queue.execute {
      native?.createDataChannel(label, wanted)?.let(channel::begin)
      channels.add(channel)
    }
    return channel
  }

  private fun <T> negotiate(step: (PeerConnection, Promise<T>) -> Unit): Promise<T> {
    val promise = Promise.pending<T>()
    WebRtc.queue.execute {
      val connection = native
      if (connection == null) {
        promise.reject(Error("The connection is closed"))
      } else {
        step(connection, promise)
      }
    }
    return promise
  }

  override fun createOffer(): Promise<String> = negotiate { connection, promise ->
    connection.createOffer(SdpPromise(promise) { it?.description ?: "" }, MediaConstraints())
  }

  override fun setOffer(sdp: String): Promise<String> = negotiate { connection, promise ->
    val offer = SessionDescription(SessionDescription.Type.OFFER, sdp)
    connection.setLocalDescription(SdpPromise(promise) { sdp }, offer)
  }

  override fun setAnswer(sdp: String): Promise<Unit> = negotiate { connection, promise ->
    val answer = SessionDescription(SessionDescription.Type.ANSWER, sdp)
    connection.setRemoteDescription(SdpPromise(promise) {}, answer)
  }

  override fun setOnState(listener: Callback<(PeerState) -> Unit>?) {
    onState = listener
  }

  override fun setOnTrack(listener: Callback<(HybridTrackSpec) -> Unit>?) {
    onTrack = listener
  }

  override fun close() {
    onState = null
    onTrack = null
    state = PeerState.CLOSED
    WebRtc.queue.execute {
      tracks.forEach(HybridTrack::end)
      tracks.clear()
      channels.forEach(HybridChannel::end)
      channels.clear()
      native?.dispose()
      native = null
    }
  }

  override fun dispose() {
    close()
    super.dispose()
  }

  companion object : HybridPeerSpec.Companion {
    override fun constructor() = HybridPeer()
  }
}
