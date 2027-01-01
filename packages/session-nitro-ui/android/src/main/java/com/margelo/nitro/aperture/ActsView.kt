package com.margelo.nitro.aperture

import android.content.Context
import android.graphics.Rect
import android.text.Editable
import android.text.InputType
import android.text.Selection
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.ErrorSource
import com.margelo.nitro.core.UncaughtErrorReporter
import com.margelo.nitro.core.callSync

/** Takes what comes from fingers, a mouse and keyboards. It draws nothing, and is a text field to keyboards. */
internal class ActsView(context: Context) : View(context) {
  var onFinger: Callback<(FingerPhase, FingerPlace) -> Unit>? = null
  var onMove: Callback<(Double, Double) -> Unit>? = null
  var onLeave: Callback<() -> Unit>? = null
  var onButton: Callback<(MouseButton, Boolean, Double, Double, HeldModifiers) -> Unit>? = null
  var onWheel: Callback<(Double, Double, Double, Double, TurnedBy, HeldModifiers) -> Unit>? = null
  var onKey: Callback<(HardKey, Boolean) -> Boolean>? = null
  var onWritten: Callback<(String) -> Unit>? = null
  var onBlur: Callback<() -> Unit>? = null

  val field: Editable = Editable.Factory.getInstance().newEditable("")
  /** What the field held when it was told of last. */
  private var told = ""

  private val density get() = resources.displayMetrics.density.toDouble()
  private val keyboards get() = context.getSystemService(InputMethodManager::class.java)

  /** The keys that the session was told are down. */
  private val pressed = mutableSetOf<Int>()

  /** Those let go of while the keyboard on the screen still had their press. */
  private val lifted = mutableSetOf<Int>()

  init {
    isFocusable = true
    isFocusableInTouchMode = true
    defaultFocusHighlightEnabled = false
  }

  /** What happens here is JavaScript's to answer at once: it runs on this thread. */
  private fun <T> ask(otherwise: T, listener: () -> T): T =
    try {
      listener()
    } catch (error: Throwable) {
      UncaughtErrorReporter.report(ErrorSource.UI_CALLBACK, error)
      otherwise
    }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      requestFocus()
    }
    if (event.isFromSource(InputDevice.SOURCE_MOUSE)) {
      // Its buttons are told of by themselves.
      if (event.actionMasked == MotionEvent.ACTION_MOVE) {
        moved(event)
      }
      return true
    }
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN,
      MotionEvent.ACTION_POINTER_DOWN -> {
        // A finger that drags moves the page, and nothing around the picture.
        parent?.requestDisallowInterceptTouchEvent(true)
        touched(FingerPhase.DOWN, event, event.actionIndex)
      }
      MotionEvent.ACTION_MOVE -> repeat(event.pointerCount) { touched(FingerPhase.MOVE, event, it) }
      MotionEvent.ACTION_UP,
      MotionEvent.ACTION_POINTER_UP -> touched(FingerPhase.UP, event, event.actionIndex)
      MotionEvent.ACTION_CANCEL -> repeat(event.pointerCount) { touched(FingerPhase.CANCEL, event, it) }
    }
    return true
  }

  private fun touched(phase: FingerPhase, event: MotionEvent, index: Int) {
    val finger = FingerPlace(
      id = event.getPointerId(index).toDouble(),
      x = event.getX(index) / density,
      y = event.getY(index) / density,
      time = event.eventTime.toDouble(),
    )
    ask(Unit) { onFinger?.callSync(phase, finger) }
  }

  private fun moved(event: MotionEvent) = ask(Unit) { onMove?.callSync(event.x / density, event.y / density) }

  override fun onHoverEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_HOVER_ENTER,
      MotionEvent.ACTION_HOVER_MOVE -> moved(event)
      MotionEvent.ACTION_HOVER_EXIT -> {
        // A button that goes down ends the hovering too, with the pointer still here.
        if (event.x < 0 || event.y < 0 || event.x >= width || event.y >= height) {
          ask(Unit) { onLeave?.callSync() }
        }
      }
    }
    return true
  }

  override fun onGenericMotionEvent(event: MotionEvent): Boolean {
    val x = event.x / density
    val y = event.y / density
    when (event.actionMasked) {
      MotionEvent.ACTION_BUTTON_PRESS,
      MotionEvent.ACTION_BUTTON_RELEASE -> {
        val button = when (event.actionButton) {
          MotionEvent.BUTTON_PRIMARY -> MouseButton.LEFT
          MotionEvent.BUTTON_SECONDARY -> MouseButton.RIGHT
          MotionEvent.BUTTON_TERTIARY -> MouseButton.MIDDLE
          MotionEvent.BUTTON_BACK -> MouseButton.BACK
          MotionEvent.BUTTON_FORWARD -> MouseButton.FORWARD
          else -> return false
        }
        val isPressed = event.actionMasked == MotionEvent.ACTION_BUTTON_PRESS
        ask(Unit) { onButton?.callSync(button, isPressed, x, y, held(event.metaState)) }
      }
      MotionEvent.ACTION_SCROLL -> {
        val right = event.getAxisValue(MotionEvent.AXIS_HSCROLL) * LINES
        val down = -event.getAxisValue(MotionEvent.AXIS_VSCROLL) * LINES
        ask(Unit) { onWheel?.callSync(x, y, right, down, TurnedBy.LINES, held(event.metaState)) }
      }
      else -> return super.onGenericMotionEvent(event)
    }
    return true
  }

  private fun held(state: Int) = HeldModifiers(
    shiftKey = state and KeyEvent.META_SHIFT_ON != 0,
    ctrlKey = state and KeyEvent.META_CTRL_ON != 0,
    altKey = state and KeyEvent.META_ALT_ON != 0,
    metaKey = state and KeyEvent.META_META_ON != 0,
  )

  override fun onKeyPreIme(keyCode: Int, event: KeyEvent): Boolean {
    if (event.action == KeyEvent.ACTION_DOWN) {
      lifted -= keyCode
    } else if (event.action == KeyEvent.ACTION_UP) {
      // Here, as a keyboard on the screen may keep this from the view: Gboard does so with Backspace.
      if (pressed.remove(keyCode)) {
        tell(event, isDown = false)
      } else {
        lifted += keyCode
      }
    }
    return super.onKeyPreIme(keyCode, event)
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (!tell(event, isDown = true)) {
      return super.onKeyDown(keyCode, event)
    }
    if (lifted.remove(keyCode)) {
      tell(event, isDown = false)
    } else {
      pressed += keyCode
    }
    return true
  }

  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
    // Key events sent by an input method can skip onKeyPreIme altogether.
    if (pressed.remove(keyCode)) {
      tell(event, isDown = false)
    }
    return KeyNames.code(keyCode) != null || super.onKeyUp(keyCode, event)
  }

  private fun tell(event: KeyEvent, isDown: Boolean): Boolean {
    val code = KeyNames.code(event.keyCode) ?: return false
    val (shift, control, alt, meta) = held(event.metaState)
    val key = HardKey(code, KeyNames.key(code, event), shift, control, alt, meta)
    return ask(false) { onKey?.callSync(key, isDown) ?: false }
  }

  override fun onCheckIsTextEditor() = true

  override fun onCreateInputConnection(attributes: EditorInfo): InputConnection {
    attributes.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
    attributes.imeOptions =
      EditorInfo.IME_FLAG_NO_FULLSCREEN or
        EditorInfo.IME_FLAG_NO_EXTRACT_UI or
        // What is written may be a password: no page says so here.
        EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING or
        EditorInfo.IME_FLAG_NO_ENTER_ACTION
    attributes.initialSelStart = Selection.getSelectionStart(field)
    attributes.initialSelEnd = Selection.getSelectionEnd(field)
    return FieldConnection(this)
  }

  fun fieldChanged() {
    val now = field.toString()
    if (now != told) {
      told = now
      ask(Unit) { onWritten?.callSync(now) }
    }
    tellCaret()
  }

  fun write(text: String) {
    if (text == field.toString()) {
      return
    }
    val wasComposing = BaseInputConnection.getComposingSpanStart(field) >= 0
    BaseInputConnection.removeComposingSpans(field)
    field.replace(0, field.length, text)
    Selection.setSelection(field, field.length)
    told = text
    if (wasComposing) {
      // The keyboard goes on with the word it had otherwise.
      keyboards.restartInput(this)
    } else {
      tellCaret()
    }
  }

  private fun tellCaret() = keyboards.updateSelection(
    this,
    Selection.getSelectionStart(field),
    Selection.getSelectionEnd(field),
    BaseInputConnection.getComposingSpanStart(field),
    BaseInputConnection.getComposingSpanEnd(field),
  )

  fun showKeyboard() {
    if (requestFocus()) {
      keyboards.showSoftInput(this, 0)
    }
  }

  /** The focus stays, for a keyboard that is not on the screen. */
  fun hideKeyboard() {
    keyboards.hideSoftInputFromWindow(windowToken, 0)
  }

  override fun onFocusChanged(hasFocus: Boolean, direction: Int, before: Rect?) {
    super.onFocusChanged(hasFocus, direction, before)
    if (!hasFocus) {
      pressed.clear()
      lifted.clear()
      ask(Unit) { onBlur?.callSync() }
    }
  }

  private companion object {
    /** To a notch of the wheel. */
    const val LINES = 3.0
  }
}
