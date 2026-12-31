internal import LiveKitWebRTC
internal import NitroModules

final class HybridTrack: HybridTrackSpec {
  private let native: LKRTCMediaStreamTrack
  let id: String
  let kind: TrackKind

  init(_ track: LKRTCMediaStreamTrack) throws {
    native = track
    id = track.trackId
    kind = track is LKRTCVideoTrack ? .video : .audio
    try super.init()
  }

  var isEnabled = true {
    didSet {
      WebRtc.queue.async { [native, isEnabled] in native.isEnabled = isEnabled }
    }
  }

  func show(_ renderer: any LKRTCVideoRenderer) {
    WebRtc.queue.async { [native] in (native as? LKRTCVideoTrack)?.add(renderer) }
  }

  func hide(_ renderer: any LKRTCVideoRenderer) {
    WebRtc.queue.async { [native] in (native as? LKRTCVideoTrack)?.remove(renderer) }
  }
}
