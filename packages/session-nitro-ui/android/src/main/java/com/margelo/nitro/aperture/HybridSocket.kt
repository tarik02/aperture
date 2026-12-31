package com.margelo.nitro.aperture

import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callSync
import com.margelo.nitro.core.invoke
import java.time.Duration
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

class HybridSocket private constructor(private val url: String) : HybridSocketSpec() {
  private var native: WebSocket? = null

  override fun open(
    onOpen: Callback<() -> Unit>,
    onText: Callback<(String) -> Unit>,
    onBytes: Callback<(ArrayBuffer) -> Unit>,
    onClose: Callback<(Double, String) -> Unit>,
  ) {
    val listener = object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) = onOpen.invoke()

      override fun onMessage(webSocket: WebSocket, text: String) = onText(text)

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) = onBytes(ArrayBuffer.copy(bytes.toByteArray()))

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(NORMAL, null)
        onClose(code.toDouble(), reason)
      }

      override fun onFailure(webSocket: WebSocket, failure: Throwable, response: Response?) =
        onClose(ABNORMAL, "")
    }
    native = client.newWebSocket(Request.Builder().url(url).build(), listener)
  }

  override fun send(message: Callback<() -> ArrayBuffer>) {
    native?.send(message.callSync().toByteArray().toByteString())
  }

  override fun close() {
    native?.close(NORMAL, null)
  }

  override fun dispose() {
    native?.cancel()
    super.dispose()
  }

  companion object : HybridSocketSpec.Companion {
    private const val NORMAL = 1000
    private const val ABNORMAL = 1006.0

    private val client by lazy { OkHttpClient.Builder().pingInterval(Duration.ofSeconds(20)).build() }

    override fun constructor(url: String) = HybridSocket(url)
  }
}
