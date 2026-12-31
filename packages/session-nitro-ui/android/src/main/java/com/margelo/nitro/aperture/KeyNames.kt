package com.margelo.nitro.aperture

import android.view.KeyEvent

/** What `KeyboardEvent` has as `code` and `key` of keys that write nothing by themselves. */
internal object KeyNames {
  private val named = mapOf(
    KeyEvent.KEYCODE_ENTER to "Enter",
    KeyEvent.KEYCODE_ESCAPE to "Escape",
    KeyEvent.KEYCODE_DEL to "Backspace",
    KeyEvent.KEYCODE_FORWARD_DEL to "Delete",
    KeyEvent.KEYCODE_TAB to "Tab",
    KeyEvent.KEYCODE_INSERT to "Insert",
    KeyEvent.KEYCODE_MOVE_HOME to "Home",
    KeyEvent.KEYCODE_MOVE_END to "End",
    KeyEvent.KEYCODE_PAGE_UP to "PageUp",
    KeyEvent.KEYCODE_PAGE_DOWN to "PageDown",
    KeyEvent.KEYCODE_DPAD_UP to "ArrowUp",
    KeyEvent.KEYCODE_DPAD_DOWN to "ArrowDown",
    KeyEvent.KEYCODE_DPAD_LEFT to "ArrowLeft",
    KeyEvent.KEYCODE_DPAD_RIGHT to "ArrowRight",
    KeyEvent.KEYCODE_SHIFT_LEFT to "ShiftLeft",
    KeyEvent.KEYCODE_SHIFT_RIGHT to "ShiftRight",
    KeyEvent.KEYCODE_CTRL_LEFT to "ControlLeft",
    KeyEvent.KEYCODE_CTRL_RIGHT to "ControlRight",
    KeyEvent.KEYCODE_ALT_LEFT to "AltLeft",
    KeyEvent.KEYCODE_ALT_RIGHT to "AltRight",
    KeyEvent.KEYCODE_META_LEFT to "MetaLeft",
    KeyEvent.KEYCODE_META_RIGHT to "MetaRight",
    KeyEvent.KEYCODE_SPACE to "Space",
    KeyEvent.KEYCODE_MINUS to "Minus",
    KeyEvent.KEYCODE_EQUALS to "Equal",
    KeyEvent.KEYCODE_LEFT_BRACKET to "BracketLeft",
    KeyEvent.KEYCODE_RIGHT_BRACKET to "BracketRight",
    KeyEvent.KEYCODE_BACKSLASH to "Backslash",
    KeyEvent.KEYCODE_SEMICOLON to "Semicolon",
    KeyEvent.KEYCODE_APOSTROPHE to "Quote",
    KeyEvent.KEYCODE_GRAVE to "Backquote",
    KeyEvent.KEYCODE_COMMA to "Comma",
    KeyEvent.KEYCODE_PERIOD to "Period",
    KeyEvent.KEYCODE_SLASH to "Slash",
    KeyEvent.KEYCODE_NUMPAD_ENTER to "NumpadEnter",
    KeyEvent.KEYCODE_NUMPAD_ADD to "NumpadAdd",
    KeyEvent.KEYCODE_NUMPAD_SUBTRACT to "NumpadSubtract",
    KeyEvent.KEYCODE_NUMPAD_MULTIPLY to "NumpadMultiply",
    KeyEvent.KEYCODE_NUMPAD_DIVIDE to "NumpadDivide",
    KeyEvent.KEYCODE_NUMPAD_DOT to "NumpadDecimal",
  )

  /** None for a key that is the phone's own, such as those of the volume. */
  fun code(keyCode: Int): String? = when (keyCode) {
    in KeyEvent.KEYCODE_A..KeyEvent.KEYCODE_Z -> "Key${'A' + (keyCode - KeyEvent.KEYCODE_A)}"
    in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> "Digit${keyCode - KeyEvent.KEYCODE_0}"
    in KeyEvent.KEYCODE_NUMPAD_0..KeyEvent.KEYCODE_NUMPAD_9 -> "Numpad${keyCode - KeyEvent.KEYCODE_NUMPAD_0}"
    in KeyEvent.KEYCODE_F1..KeyEvent.KEYCODE_F12 -> "F${keyCode - KeyEvent.KEYCODE_F1 + 1}"
    else -> named[keyCode]
  }

  /** What the key writes, or its name. */
  fun key(code: String, event: KeyEvent): String {
    val written = event.getUnicodeChar(event.metaState and KeyEvent.META_CTRL_MASK.inv() and KeyEvent.META_META_MASK.inv())
    val isAccent = written and KeyCharacterMapAccent != 0
    if (written >= ' '.code && !isAccent) {
      return String(Character.toChars(written))
    }
    return code.removeSuffix("Left").removeSuffix("Right").takeIf { it in modifiers } ?: code.removePrefix("Numpad")
  }

  private const val KeyCharacterMapAccent = android.view.KeyCharacterMap.COMBINING_ACCENT
  private val modifiers = setOf("Shift", "Control", "Alt", "Meta")
}
