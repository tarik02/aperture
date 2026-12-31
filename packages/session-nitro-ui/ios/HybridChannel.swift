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

  func send(message: any Callback<(), ArrayBuffer>) throws {
    let sent = LKRTCDataBuffer(data: try message.callSync().toData(copyIfNeeded: true), isBinary: true)
    WebRtc.queue.async { [self] in
      _ = native?.sendData(sent)
    }
  }
}
