internal import NitroModules
internal import NitroModulesCxx
internal import NitroUIErrorReporting
internal import UIKit

/** Takes what comes from fingers, a mouse and keyboards. It draws nothing. */
final class ActsView: UIView {
  var onFinger: (any Callback<(FingerPhase, FingerPlace), Void>)?
  var onMove: (any Callback<(Double, Double), Void>)?
  var onLeave: (any Callback<(), Void>)?
  var onButton: (any Callback<(MouseButton, Bool, Double, Double, HeldModifiers), Void>)?
  var onWheel: (any Callback<(Double, Double, Double, Double, TurnedBy, HeldModifiers), Void>)?
  var onKey: (any Callback<(HardKey, Bool), Bool>)?
  var onWritten: (any Callback<String, Void>)?
  var onBlur: (any Callback<(), Void>)?

  let field = KeyField()
  /** The numbers of the fingers that are down: a touch is the same object until it ends. */
  private var fingers: [ObjectIdentifier: Int] = [:]
  private var buttons: [ObjectIdentifier: MouseButton] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    isMultipleTouchEnabled = true
    addSubview(field)
    field.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
    field.onWritten = { [weak self] text in self?.ask { try self?.onWritten?.callSync(text) } }
    field.onBlur = { [weak self] in self?.blurred() }
    field.onPresses = { [weak self] presses, isDown in self?.passOn(presses, isDown: isDown) ?? presses }

    addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered)))
    let wheel = UIPanGestureRecognizer(target: self, action: #selector(scrolled))
    wheel.allowedScrollTypesMask = .all
    // Turned alone: fingers are told of one by one.
    wheel.allowedTouchTypes = []
    addGestureRecognizer(wheel)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("Not made from a storyboard")
  }

  /** What happens here is JavaScript's to answer at once: it runs on this thread. */
  @discardableResult
  private func ask<Answer>(_ listener: () throws -> Answer) -> Answer? {
    do {
      return try listener()
    } catch {
      UncaughtErrorReporter.report(.uiCallback, error)
      return nil
    }
  }

  // MARK: Fingers and buttons

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    if !field.isFirstResponder {
      becomeFirstResponder()
    }
    for touch in touches {
      if touch.type == .indirectPointer {
        let button = MouseButton(event?.buttonMask ?? .primary)
        buttons[ObjectIdentifier(touch)] = button
        pressed(button, true, touch, event)
      } else {
        let number = (0...).first { !fingers.values.contains($0) } ?? 0
        fingers[ObjectIdentifier(touch)] = number
        touched(.down, touch, number)
      }
    }
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    for touch in touches {
      if buttons[ObjectIdentifier(touch)] != nil {
        moved(to: touch.location(in: self))
      } else if let number = fingers[ObjectIdentifier(touch)] {
        touched(.move, touch, number)
      }
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    lifted(touches, event, .up)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    lifted(touches, event, .cancel)
  }

  private func lifted(_ touches: Set<UITouch>, _ event: UIEvent?, _ phase: FingerPhase) {
    for touch in touches {
      if let button = buttons.removeValue(forKey: ObjectIdentifier(touch)) {
        pressed(button, false, touch, event)
      } else if let number = fingers.removeValue(forKey: ObjectIdentifier(touch)) {
        touched(phase, touch, number)
      }
    }
  }

  private func touched(_ phase: FingerPhase, _ touch: UITouch, _ number: Int) {
    let place = touch.preciseLocation(in: self)
    let finger = FingerPlace(id: Double(number), x: Double(place.x), y: Double(place.y), time: touch.timestamp * 1000)
    ask { try onFinger?.callSync(phase, finger) }
  }

  private func pressed(_ button: MouseButton, _ isPressed: Bool, _ touch: UITouch, _ event: UIEvent?) {
    let place = touch.location(in: self)
    let modifiers = HeldModifiers(event?.modifierFlags ?? [])
    ask { try onButton?.callSync(button, isPressed, Double(place.x), Double(place.y), modifiers) }
  }

  private func moved(to place: CGPoint) {
    ask { try onMove?.callSync(Double(place.x), Double(place.y)) }
  }

  @objc private func hovered(_ pointer: UIHoverGestureRecognizer) {
    switch pointer.state {
    case .began, .changed:
      moved(to: pointer.location(in: self))
    default:
      // A button that goes down ends the hovering too, with the pointer still here.
      if buttons.isEmpty {
        ask { try onLeave?.callSync() }
      }
    }
  }

  @objc private func scrolled(_ wheel: UIPanGestureRecognizer) {
    let by = wheel.translation(in: self)
    wheel.setTranslation(.zero, in: self)
    guard by != .zero else { return }
    let place = wheel.location(in: self)
    // The page goes with the fingers: what the wheel turns by is the other way.
    let modifiers = HeldModifiers(wheel.modifierFlags)
    ask {
      try onWheel?.callSync(
        Double(place.x), Double(place.y), Double(-by.x), Double(-by.y), TurnedBy.pixels, modifiers)
    }
  }

  // MARK: Keys

  override var canBecomeFirstResponder: Bool { return true }

  func showKeyboard() {
    field.becomeFirstResponder()
  }

  /** The keys of another keyboard come here still. */
  func hideKeyboard() {
    if field.isFirstResponder {
      becomeFirstResponder()
    }
  }

  override func resignFirstResponder() -> Bool {
    let isLeft = super.resignFirstResponder()
    if isLeft {
      blurred()
    }
    return isLeft
  }

  /** Between this view and its field the keys stay here. */
  private func blurred() {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.isFirstResponder, !self.field.isFirstResponder else { return }
      self.ask { try self.onBlur?.callSync() }
    }
  }

  private func passOn(_ presses: Set<UIPress>, isDown: Bool) -> Set<UIPress> {
    return presses.filter { press in
      guard let key = press.key.flatMap(KeyNames.hardKey) else { return true }
      return ask { try onKey?.callSync(key, isDown) ?? false } != true
    }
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
