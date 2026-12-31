package com.margelo.nitro.aperture

import com.margelo.nitro.core.Callback
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridInputView
private constructor(private val acts: ActsView, override val nativeState: ViewState) :
  HybridInputViewSpec(), NativeView, ViewOperations by nativeState {
  init {
    nativeState.bind(this)
  }

  override fun setOnFinger(listener: Callback<(FingerPhase, FingerPlace) -> Unit>?) {
    acts.onFinger = listener
  }

  override fun setOnMove(listener: Callback<(Double, Double) -> Unit>?) {
    acts.onMove = listener
  }

  override fun setOnLeave(listener: Callback<() -> Unit>?) {
    acts.onLeave = listener
  }

  override fun setOnButton(listener: Callback<(MouseButton, Boolean, Double, Double, HeldModifiers) -> Unit>?) {
    acts.onButton = listener
  }

  override fun setOnWheel(
    listener: Callback<(Double, Double, Double, Double, TurnedBy, HeldModifiers) -> Unit>?
  ) {
    acts.onWheel = listener
  }

  override fun setOnKey(listener: Callback<(HardKey, Boolean) -> Boolean>?) {
    acts.onKey = listener
  }

  override fun setOnWritten(listener: Callback<(String) -> Unit>?) {
    acts.onWritten = listener
  }

  override fun setOnBlur(listener: Callback<() -> Unit>?) {
    acts.onBlur = listener
  }

  override fun setWritten(text: String) = acts.write(text)

  override fun showKeyboard() = acts.showKeyboard()

  override fun hideKeyboard() = acts.hideKeyboard()

  companion object : HybridInputViewSpec.Companion {
    override fun constructor(): HybridInputView {
      val acts = ActsView(AndroidHost.context)
      return HybridInputView(acts, ViewState(acts))
    }
  }
}
