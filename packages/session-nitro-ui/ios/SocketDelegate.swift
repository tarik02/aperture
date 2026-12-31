internal import Foundation

/** A session of the system holds its delegate, so this one holds what it tells only by the closures. */
final class SocketDelegate: NSObject, URLSessionWebSocketDelegate {
  var onOpen: () -> Void = {}
  var onClose: (Int, String) -> Void = { _, _ in }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?
  ) {
    onOpen()
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    onClose(closeCode.rawValue, reason.map { String(decoding: $0, as: UTF8.self) } ?? "")
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    onClose(URLSessionWebSocketTask.CloseCode.abnormalClosure.rawValue, "")
  }
}
