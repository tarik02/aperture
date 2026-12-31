internal import LiveKitWebRTC

final class ChannelDelegate: NSObject, LKRTCDataChannelDelegate {
  var onState: (LKRTCDataChannelState) -> Void = { _ in }

  func dataChannelDidChangeState(_ channel: LKRTCDataChannel) {
    onState(channel.readyState)
  }

  func dataChannel(_ channel: LKRTCDataChannel, didReceiveMessageWith buffer: LKRTCDataBuffer) {}
}
