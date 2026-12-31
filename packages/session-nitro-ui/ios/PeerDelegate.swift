internal import LiveKitWebRTC

/** The two things a connection that only receives has to tell. It tells them on a thread of WebRTC. */
final class PeerDelegate: NSObject, LKRTCPeerConnectionDelegate {
  var onState: (LKRTCPeerConnectionState) -> Void = { _ in }
  var onMedia: (LKRTCMediaStreamTrack) -> Void = { _ in }

  func peerConnection(_ connection: LKRTCPeerConnection, didChange state: LKRTCPeerConnectionState) {
    onState(state)
  }

  func peerConnection(_ connection: LKRTCPeerConnection, didStartReceivingOn transceiver: LKRTCRtpTransceiver) {
    if let track = transceiver.receiver.track {
      onMedia(track)
    }
  }

  func peerConnection(_ connection: LKRTCPeerConnection, didChange state: LKRTCSignalingState) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didAdd stream: LKRTCMediaStream) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didRemove stream: LKRTCMediaStream) {}
  func peerConnectionShouldNegotiate(_ connection: LKRTCPeerConnection) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didChange state: LKRTCIceConnectionState) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didChange state: LKRTCIceGatheringState) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didGenerate candidate: LKRTCIceCandidate) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didRemove candidates: [LKRTCIceCandidate]) {}
  func peerConnection(_ connection: LKRTCPeerConnection, didOpen channel: LKRTCDataChannel) {}
}
