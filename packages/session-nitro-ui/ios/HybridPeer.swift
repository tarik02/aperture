internal import Foundation
internal import LiveKitWebRTC
internal import NitroModules

final class HybridPeer: HybridPeerSpec {
  private(set) var state = PeerState.new
  private var onState: (any Callback<PeerState, Void>)?
  private var onTrack: (any Callback<any HybridTrackSpec, Void>)?
  private let delegate = PeerDelegate()

  // Only on the queue.
  private var native: LKRTCPeerConnection?
  private var channels: [HybridChannel] = []

  init() throws {
    try super.init()
    delegate.onState = { [weak self] next in
      DispatchQueue.main.async { self?.became(next) }
    }
    delegate.onMedia = { [weak self] media in
      DispatchQueue.main.async { self?.received(media) }
    }
    WebRtc.queue.async { [self] in
      let configuration = LKRTCConfiguration()
      configuration.sdpSemantics = .unifiedPlan
      native = WebRtc.factory.peerConnection(with: configuration, constraints: Self.nothing, delegate: delegate)
    }
  }

  private static var nothing: LKRTCMediaConstraints {
    return LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
  }

  private func became(_ next: LKRTCPeerConnectionState) {
    guard state != .closed else { return }
    state = switch next {
    case .new: .new
    case .connecting: .connecting
    case .connected: .connected
    case .disconnected: .disconnected
    case .failed: .failed
    case .closed: .closed
    @unknown default: state
    }
    onState?.callAndForget(state)
  }

  private func received(_ media: LKRTCMediaStreamTrack) {
    guard state != .closed, let track = try? HybridTrack(media) else { return }
    if track.kind == .audio {
      WebRtc.allowSound()
    }
    onTrack?.callAndForget(track)
  }

  func receive(kind: TrackKind) throws {
    WebRtc.queue.async { [self] in
      let wanted = LKRTCRtpTransceiverInit()
      wanted.direction = .recvOnly
      _ = native?.addTransceiver(of: kind == .video ? .video : .audio, init: wanted)
    }
  }

  func openChannel(label: String, options: ChannelOptions) throws -> any HybridChannelSpec {
    let channel = try HybridChannel()
    let wanted = LKRTCDataChannelConfiguration()
    wanted.isOrdered = options.ordered
    if let most = options.maxRetransmits {
      wanted.maxRetransmits = Int32(most)
    }
    WebRtc.queue.async { [self] in
      guard let made = native?.dataChannel(forLabel: label, configuration: wanted) else { return }
      channel.begin(made)
      channels.append(channel)
    }
    return channel
  }

  /** Runs a step of the negotiation, which ends on a thread of WebRTC. */
  private func negotiate<T>(
    _ promise: any Promise<T>, _ step: @escaping (LKRTCPeerConnection, any Promise<T>) -> Void
  ) -> any Promise<T> {
    WebRtc.queue.async { [self] in
      guard let native else {
        promise.reject(withError: RuntimeError("The connection is closed"))
        return
      }
      step(native, promise)
    }
    return promise
  }

  func createOffer() throws -> any Promise<String> {
    return negotiate(.pending()) { connection, promise in
      connection.offer(for: Self.nothing) { offer, error in
        if let offer {
          promise.resolve(result: offer.sdp)
        } else {
          promise.reject(withError: error ?? RuntimeError("WebRTC made no offer"))
        }
      }
    }
  }

  func setOffer(sdp: String) throws -> any Promise<String> {
    return negotiate(.pending()) { connection, promise in
      connection.setLocalDescription(LKRTCSessionDescription(type: .offer, sdp: sdp)) { error in
        if let error {
          promise.reject(withError: error)
        } else {
          promise.resolve(result: sdp)
        }
      }
    }
  }

  func setAnswer(sdp: String) throws -> any Promise<Void> {
    return negotiate(.pending()) { connection, promise in
      connection.setRemoteDescription(LKRTCSessionDescription(type: .answer, sdp: sdp)) { error in
        if let error {
          promise.reject(withError: error)
        } else {
          promise.resolve()
        }
      }
    }
  }

  func setOnState(listener: (any Callback<PeerState, Void>)?) throws {
    onState = listener
  }

  func setOnTrack(listener: (any Callback<any HybridTrackSpec, Void>)?) throws {
    onTrack = listener
  }

  func close() throws {
    state = .closed
    onState = nil
    onTrack = nil
    WebRtc.queue.async { [self] in
      channels.forEach { $0.end() }
      channels = []
      native?.close()
      native = nil
    }
  }
}
