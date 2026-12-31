internal import UIKit

/** What `KeyboardEvent` has as `code` and `key`. */
enum KeyNames {
  /** By their place on a keyboard, with what those write that have a name for it. */
  private static let named: [UIKeyboardHIDUsage: String] = [
    .keyboardReturnOrEnter: "Enter", .keyboardEscape: "Escape", .keyboardDeleteOrBackspace: "Backspace",
    .keyboardDeleteForward: "Delete", .keyboardTab: "Tab", .keyboardInsert: "Insert",
    .keyboardHome: "Home", .keyboardEnd: "End", .keyboardPageUp: "PageUp", .keyboardPageDown: "PageDown",
    .keyboardUpArrow: "ArrowUp", .keyboardDownArrow: "ArrowDown",
    .keyboardLeftArrow: "ArrowLeft", .keyboardRightArrow: "ArrowRight",
    .keyboardLeftShift: "ShiftLeft", .keyboardRightShift: "ShiftRight",
    .keyboardLeftControl: "ControlLeft", .keyboardRightControl: "ControlRight",
    .keyboardLeftAlt: "AltLeft", .keyboardRightAlt: "AltRight",
    .keyboardLeftGUI: "MetaLeft", .keyboardRightGUI: "MetaRight",
    .keypadEnter: "NumpadEnter",
  ]

  private static let writing: [UIKeyboardHIDUsage: String] = [
    .keyboardSpacebar: "Space", .keyboardHyphen: "Minus", .keyboardEqualSign: "Equal",
    .keyboardOpenBracket: "BracketLeft", .keyboardCloseBracket: "BracketRight", .keyboardBackslash: "Backslash",
    .keyboardSemicolon: "Semicolon", .keyboardQuote: "Quote", .keyboardGraveAccentAndTilde: "Backquote",
    .keyboardComma: "Comma", .keyboardPeriod: "Period", .keyboardSlash: "Slash",
    .keyboardNonUSBackslash: "IntlBackslash", .keyboard0: "Digit0", .keypad0: "Numpad0",
    .keypadPlus: "NumpadAdd", .keypadHyphen: "NumpadSubtract", .keypadAsterisk: "NumpadMultiply",
    .keypadSlash: "NumpadDivide", .keypadPeriod: "NumpadDecimal",
  ]

  private static func numbered(_ usage: UIKeyboardHIDUsage) -> String? {
    let place = usage.rawValue
    func after(_ first: UIKeyboardHIDUsage) -> Int { return place - first.rawValue }
    switch usage {
    case .keyboardA ... .keyboardZ: return "Key\(Character(UnicodeScalar(UInt8(65 + after(.keyboardA)))))"
    case .keyboard1 ... .keyboard9: return "Digit\(1 + after(.keyboard1))"
    case .keypad1 ... .keypad9: return "Numpad\(1 + after(.keypad1))"
    case .keyboardF1 ... .keyboardF12: return "F\(1 + after(.keyboardF1))"
    default: return nil
    }
  }

  static func isNamed(_ usage: UIKeyboardHIDUsage) -> Bool {
    return named[usage] != nil || (.keyboardF1 ... .keyboardF12).contains(usage)
  }

  /** None for a key that there is no name for here. */
  static func hardKey(_ key: UIKey) -> HardKey? {
    guard let code = named[key.keyCode] ?? writing[key.keyCode] ?? numbered(key.keyCode) else { return nil }
    let flags = key.modifierFlags
    let written = flags.isDisjoint(with: [.control, .command]) ? key.characters : key.charactersIgnoringModifiers
    return HardKey(
      code: code, key: isNamed(key.keyCode) ? name(of: code) : written,
      shiftKey: flags.contains(.shift), ctrlKey: flags.contains(.control),
      altKey: flags.contains(.alternate), metaKey: flags.contains(.command))
  }

  private static func name(of code: String) -> String {
    for modifier in ["Shift", "Control", "Alt", "Meta"] where code.hasPrefix(modifier) {
      return modifier
    }
    return code == "NumpadEnter" ? "Enter" : code
  }
}

extension UIKeyboardHIDUsage: @retroactive Comparable {
  public static func < (one: UIKeyboardHIDUsage, other: UIKeyboardHIDUsage) -> Bool {
    return one.rawValue < other.rawValue
  }
}
