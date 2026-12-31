package com.margelo.nitro.aperture

import com.margelo.nitro.renderer.AndroidHost

class HybridDevice : HybridDeviceSpec() {
  companion object : HybridDeviceSpec.Companion {
    /** The least width of a tablet, as Android's own resources tell them apart. */
    private const val TABLET_DP = 600

    override val isPhone: Boolean
      get() = AndroidHost.context.resources.configuration.smallestScreenWidthDp < TABLET_DP

    override val scale: Double
      get() = AndroidHost.context.resources.displayMetrics.density.toDouble()
  }
}
