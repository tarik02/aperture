internal import UIKit

/** What the keyboard on the screen writes into. Nobody sees it. */
final class KeyField: UITextField, UITextFieldDelegate {
  var onWritten: (String) -> Void = { _ in }
  var onBlur: () -> Void = {}
  /** Tells which keys were not taken. */
  var onPresses: (Set<UIPress>, Bool) -> Set<UIPress> = { presses, _ in presses }

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    // Not hidden: what is hidden gets no keyboard.
    alpha = 0
    isAccessibilityElement = false
    autocapitalizationType = .none
    autocorrectionType = .no
    spellCheckingType = .no
    smartQuotesType = .no
    smartDashesType = .no
    smartInsertDeleteType = .no
    if #available(iOS 17.0, *) {
      inlinePredictionType = .no
    }
    addAction(UIAction { [weak self] _ in self?.tell() }, for: .editingChanged)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("Not made from a storyboard")
  }

  /** Fingers go by it. One that takes no interaction at all would get no focus either. */
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { return false }

  private func tell() {
    onWritten(text ?? "")
  }

  func textFieldShouldReturn(_ field: UITextField) -> Bool {
    // One line has no Enter in it, but it is told of as in one that has.
    onWritten("\(text ?? "")\n")
    return false
  }

  override func resignFirstResponder() -> Bool {
    let isLeft = super.resignFirstResponder()
    if isLeft {
      onBlur()
    }
    return isLeft
  }

  /** Whether the system has to make a letter of it, by an input method or an accent before it. */
  private func isComposed(_ press: UIPress) -> Bool {
    guard let key = press.key, !KeyNames.isNamed(key.keyCode) || markedTextRange != nil else { return false }
    guard key.modifierFlags.isDisjoint(with: [.control, .command]) else { return false }
    let language = textInputMode?.primaryLanguage ?? ""
    return markedTextRange != nil || key.characters.isEmpty
      || ["zh", "ja", "ko", "vi"].contains { language.hasPrefix($0) }
  }

  private func passOn(_ presses: Set<UIPress>, isDown: Bool) -> Set<UIPress> {
    let composed = presses.filter(isComposed)
    return composed.union(onPresses(presses.subtracting(composed), isDown))
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let left = passOn(presses, isDown: true)
    if !left.isEmpty {
      super.pressesBegan(left, with: event)
    }
  }

  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let left = passOn(presses, isDown: false)
    if !left.isEmpty {
      super.pressesEnded(left, with: event)
    }
  }
}
