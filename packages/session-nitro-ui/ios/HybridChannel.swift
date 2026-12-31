internal import Foundation
internal import LiveKitWebRTC
internal import NitroModules

final class HybridChannel: HybridChannelSpec {
  private let delegate = ChannelDelegate()
  // Only on the queue.
  private var native: LKRTCDataChannel?
  private(set) var isOpen = false

  /** On the queue. */
  func begin(_ channel: LKRTCDataChannel) {
    delegate.onState = { [weak self] state in
      DispatchQueue.main.async { self?.isOpen = state == .open }
    }
    native = channel
    channel.delegate = delegate
  }

  /** On the queue. */
  func end() {
    native?.delegate = nil
    native?.close()
    native = nil
    DispatchQueue.main.async { self.isOpen = false }
  }

  func send(message: ArrayBuffer) throws {
    let data = message.toData(copyIfNeeded: true)
    WebRtc.queue.async { [self] in
      _ = native?.sendData(LKRTCDataBuffer(data: data, isBinary: true))
    }
  }
}
