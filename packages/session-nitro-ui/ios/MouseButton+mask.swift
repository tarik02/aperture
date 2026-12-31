internal import UIKit

extension MouseButton {
  init(_ mask: UIEvent.ButtonMask) {
    if mask.contains(.secondary) {
      self = .right
    } else if mask.contains(UIEvent.ButtonMask(rawValue: 1 << 2)) {
      self = .middle
    } else {
      self = .left
    }
  }
}
