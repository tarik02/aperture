package com.margelo.nitro.aperture

import livekit.org.webrtc.DataChannel
import livekit.org.webrtc.IceCandidate
import livekit.org.webrtc.MediaStream
import livekit.org.webrtc.MediaStreamTrack
import livekit.org.webrtc.PeerConnection
import livekit.org.webrtc.RtpTransceiver

/** The two things a connection that only receives has to tell. It tells them on a thread of WebRTC. */
internal class PeerObserver(
  private val onState: (PeerConnection.PeerConnectionState) -> Unit,
  private val onMedia: (MediaStreamTrack) -> Unit,
) : PeerConnection.Observer {
  override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) = onState(newState)

  override fun onTrack(transceiver: RtpTransceiver) {
    transceiver.receiver.track()?.let(onMedia)
  }

  override fun onSignalingChange(state: PeerConnection.SignalingState) {}

  override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {}

  override fun onIceConnectionReceivingChange(isReceiving: Boolean) {}

  override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {}

  override fun onIceCandidate(candidate: IceCandidate) {}

  override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) {}

  override fun onAddStream(stream: MediaStream) {}

  override fun onRemoveStream(stream: MediaStream) {}

  override fun onDataChannel(channel: DataChannel) {}

  override fun onRenegotiationNeeded() {}
}
