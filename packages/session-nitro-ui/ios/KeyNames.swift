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

  private static let numbered: [UIKeyboardHIDUsage: String] = {
    var names: [UIKeyboardHIDUsage: String] = [:]
    func name(from first: UIKeyboardHIDUsage, _ all: [String]) {
      for (step, code) in all.enumerated() {
        if let usage = UIKeyboardHIDUsage(rawValue: first.rawValue + step) {
          names[usage] = code
        }
      }
    }
    name(from: .keyboardA, "ABCDEFGHIJKLMNOPQRSTUVWXYZ".map { "Key\($0)" })
    name(from: .keyboard1, (1...9).map { "Digit\($0)" })
    name(from: .keypad1, (1...9).map { "Numpad\($0)" })
    return names
  }()

  private static let functions = (1...12).map { "F\($0)" }

  private static func function(_ usage: UIKeyboardHIDUsage) -> String? {
    let step = usage.rawValue - UIKeyboardHIDUsage.keyboardF1.rawValue
    return functions.indices.contains(step) ? functions[step] : nil
  }

  static func isNamed(_ usage: UIKeyboardHIDUsage) -> Bool {
    return named[usage] != nil || function(usage) != nil
  }

  /** None for a key that there is no name for here. */
  static func hardKey(_ key: UIKey) -> HardKey? {
    guard let code = named[key.keyCode] ?? function(key.keyCode) ?? writing[key.keyCode] ?? numbered[key.keyCode]
    else { return nil }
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
