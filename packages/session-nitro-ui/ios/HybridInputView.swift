internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridInputView: HybridInputViewSpec {
  typealias AllowedChildrenType = Never

  let view = ActsView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  func setOnFinger(listener: (any Callback<(FingerPhase, FingerPlace), Void>)?) throws {
    view.onFinger = listener
  }

  func setOnMove(listener: (any Callback<(Double, Double), Void>)?) throws {
    view.onMove = listener
  }

  func setOnLeave(listener: (any Callback<(), Void>)?) throws {
    view.onLeave = listener
  }

  func setOnButton(listener: (any Callback<(MouseButton, Bool, Double, Double, HeldModifiers), Void>)?) throws {
    view.onButton = listener
  }

  func setOnWheel(
    listener: (any Callback<(Double, Double, Double, Double, TurnedBy, HeldModifiers), Void>)?
  ) throws {
    view.onWheel = listener
  }

  func setOnKey(listener: (any Callback<(HardKey, Bool), Bool>)?) throws {
    view.onKey = listener
  }

  func setOnWritten(listener: (any Callback<String, Void>)?) throws {
    view.onWritten = listener
  }

  func setOnBlur(listener: (any Callback<(), Void>)?) throws {
    view.onBlur = listener
  }

  func setWritten(text: String) throws {
    view.field.text = text
  }

  func showKeyboard() throws {
    view.showKeyboard()
  }

  func hideKeyboard() throws {
    view.hideKeyboard()
  }
}
