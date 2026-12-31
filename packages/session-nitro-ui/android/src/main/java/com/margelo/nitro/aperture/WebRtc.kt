package com.margelo.nitro.aperture

import android.content.Context
import android.media.AudioAttributes
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import livekit.org.webrtc.DefaultVideoDecoderFactory
import livekit.org.webrtc.EglBase
import livekit.org.webrtc.PeerConnectionFactory
import livekit.org.webrtc.audio.JavaAudioDeviceModule

/** What all connections of the app have in common. */
internal object WebRtc {
  /** A call of WebRTC waits for WebRTC's own threads, which the thread that draws must not. */
  val queue: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "aperture-webrtc") }

  val egl: EglBase by lazy { EglBase.create() }

  private var made: PeerConnectionFactory? = null

  /** Only on the queue. */
  fun factory(context: Context): PeerConnectionFactory = made ?: make(context).also { made = it }

  private fun make(context: Context): PeerConnectionFactory {
    val options = PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions()
    PeerConnectionFactory.initialize(options)
    // Not as a call: a page's sound goes by the volume of media, and nothing here is recorded.
    val sound = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
      .build()
    val speaker = JavaAudioDeviceModule.builder(context)
      .setAudioAttributes(sound)
      .setUseStereoOutput(true)
      .createAudioDeviceModule()
    return PeerConnectionFactory.builder()
      .setAudioDeviceModule(speaker)
      .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
      .createPeerConnectionFactory()
  }
}
