internal import Foundation
internal import NitroModules

final class HybridSocket: HybridSocketSpec, @unchecked Sendable {
  /** A picture that was copied comes as one message. */
  private static let most = 64 * 1024 * 1024
  private static let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return queue
  }()
  private static let session = URLSession(configuration: .ephemeral, delegate: nil, delegateQueue: queue)

  private let task: URLSessionWebSocketTask
  private let delegate = SocketDelegate()
  // Only on the queue.
  private var isOver = false

  init(url: String) throws {
    guard let address = URL(string: url) else {
      throw RuntimeError("This is no address of a session")
    }
    task = Self.session.webSocketTask(with: address)
    task.maximumMessageSize = Self.most
    try super.init()
  }

  deinit {
    task.cancel(with: .goingAway, reason: nil)
  }

  func open(
    onOpen: any Callback<(), Void>, onText: any Callback<String, Void>, onBytes: any Callback<ArrayBuffer, Void>,
    onClose: any Callback<(Double, String), Void>
  ) throws {
    delegate.onOpen = { onOpen.callAndForget() }
    delegate.onClose = { [weak self] code, reason in
      guard let self, !self.isOver else { return }
      self.isOver = true
      onClose.callAndForget(Double(code), reason)
    }
    task.delegate = delegate
    task.resume()
    receive(onText, onBytes)
  }

  private func receive(_ onText: any Callback<String, Void>, _ onBytes: any Callback<ArrayBuffer, Void>) {
    task.receive { [weak self] result in
      // How it ended, the delegate is told.
      guard case .success(let message) = result, let self else { return }
      switch message {
      case .string(let text):
        onText.callAndForget(text)
      case .data(let data):
        if let bytes = try? ArrayBuffer.copy(data: data) {
          onBytes.callAndForget(bytes)
        }
      @unknown default:
        break
      }
      self.receive(onText, onBytes)
    }
  }

  func send(message: any Callback<(), ArrayBuffer>) throws {
    let bytes = try message.callSync().toData(copyIfNeeded: true)
    // Messages leave in the order they were given. One that could not be sent has the connection end.
    task.send(.data(bytes)) { [task] error in
      if error != nil {
        task.cancel(with: .abnormalClosure, reason: nil)
      }
    }
  }

  func close() throws {
    task.cancel(with: .normalClosure, reason: nil)
  }
}
