internal import AVFAudio
internal import Foundation
internal import LiveKitWebRTC

/** What all connections of the app have in common. */
enum WebRtc {
  /** A call of WebRTC waits for WebRTC's own threads, which the thread that draws must not. */
  static let queue = DispatchQueue(label: "dev.aperture.webrtc")

  /** Only on the queue. */
  static let factory: LKRTCPeerConnectionFactory = {
    LKRTCInitializeSSL()
    // The other kind of module opens the microphone also to play.
    return LKRTCPeerConnectionFactory(
      audioDeviceModuleType: .audioEngine, bypassVoiceProcessing: true, encoderFactory: nil,
      decoderFactory: LKRTCDefaultVideoDecoderFactory(), audioProcessingModule: nil)
  }()

  /** A page is heard as a film is, and beside what else plays. An app that records keeps what it has. */
  static func allowSound() {
    let session = AVAudioSession.sharedInstance()
    if session.category != .playAndRecord {
      try? session.setCategory(.playback, options: .mixWithOthers)
    }
  }
}
