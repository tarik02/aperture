package com.margelo.nitro.aperture

import com.margelo.nitro.core.Promise
import livekit.org.webrtc.SdpObserver
import livekit.org.webrtc.SessionDescription

/** Settles a promise as a step of the negotiation ends. */
internal class SdpPromise<T>(
  private val promise: Promise<T>,
  private val given: (SessionDescription?) -> T,
) : SdpObserver {
  override fun onCreateSuccess(description: SessionDescription) = promise.resolve(given(description))

  override fun onSetSuccess() = promise.resolve(given(null))

  override fun onCreateFailure(reason: String?) = promise.reject(Error(reason ?: "WebRTC made no offer"))

  override fun onSetFailure(reason: String?) = promise.reject(Error(reason ?: "WebRTC took no description"))
}
