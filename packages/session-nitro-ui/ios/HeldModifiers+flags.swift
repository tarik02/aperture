internal import UIKit

extension HeldModifiers {
  init(_ flags: UIKeyModifierFlags) {
    self.init(
      shiftKey: flags.contains(.shift), ctrlKey: flags.contains(.control), altKey: flags.contains(.alternate),
      metaKey: flags.contains(.command))
  }
}
