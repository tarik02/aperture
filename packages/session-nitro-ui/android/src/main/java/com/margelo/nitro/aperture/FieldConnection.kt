package com.margelo.nitro.aperture

import android.view.inputmethod.BaseInputConnection

/** Between the keyboard on the screen and the field, which is told of a change once all of it is there. */
internal class FieldConnection(private val view: ActsView) : BaseInputConnection(view, true) {
  private var depth = 0

  override fun getEditable() = view.field

  override fun beginBatchEdit(): Boolean {
    depth += 1
    return true
  }

  override fun endBatchEdit(): Boolean {
    if (depth > 0) {
      depth -= 1
    }
    if (depth == 0) {
      view.fieldChanged()
    }
    return depth > 0
  }

  override fun setSelection(start: Int, end: Int): Boolean {
    val isSet = super.setSelection(start, end)
    view.fieldChanged()
    return isSet
  }
}
