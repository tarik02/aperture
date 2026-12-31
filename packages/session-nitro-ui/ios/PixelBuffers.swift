internal import CoreVideo
internal import LiveKitWebRTC

/** Gives a frame's pixels as the system shows them. Used by one thread at a time. */
final class PixelBuffers {
  private var pool: CVPixelBufferPool?
  private var width = 0
  private var height = 0

  func pixels(of frame: LKRTCVideoFrame) -> CVPixelBuffer? {
    // H.264 is decoded by the system, whose pixels these are already.
    if let decoded = frame.buffer as? LKRTCCVPixelBuffer {
      return decoded.pixelBuffer
    }
    return copy(frame.buffer.toI420())
  }

  private func copy(_ planes: any LKRTCI420BufferProtocol) -> CVPixelBuffer? {
    guard let target = next(width: Int(planes.width), height: Int(planes.height)) else { return nil }
    CVPixelBufferLockBaseAddress(target, [])
    defer { CVPixelBufferUnlockBaseAddress(target, []) }
    guard let luma = CVPixelBufferGetBaseAddressOfPlane(target, 0),
      let chroma = CVPixelBufferGetBaseAddressOfPlane(target, 1)
    else { return nil }
    LKRTCYUVHelper.i420(
      toNV12: planes.dataY, srcStrideY: planes.strideY, srcU: planes.dataU, srcStrideU: planes.strideU,
      srcV: planes.dataV, srcStrideV: planes.strideV,
      dstY: luma.assumingMemoryBound(to: UInt8.self), dstStrideY: Int32(CVPixelBufferGetBytesPerRowOfPlane(target, 0)),
      dstUV: chroma.assumingMemoryBound(to: UInt8.self),
      dstStrideUV: Int32(CVPixelBufferGetBytesPerRowOfPlane(target, 1)),
      width: planes.width, height: planes.height)
    return target
  }

  private func next(width: Int, height: Int) -> CVPixelBuffer? {
    if pool == nil || width != self.width || height != self.height {
      let wanted: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
      ]
      pool = nil
      CVPixelBufferPoolCreate(nil, nil, wanted as CFDictionary, &pool)
      self.width = width
      self.height = height
    }
    guard let pool else { return nil }
    var made: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made)
    return made
  }
}
