internal import CoreMedia

extension CMSampleBuffer {
  /** A frame that is shown as it comes, whenever that is. */
  static func shownAtOnce(_ pixels: CVPixelBuffer) -> CMSampleBuffer? {
    let timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
    guard let format = try? CMVideoFormatDescription(imageBuffer: pixels),
      let sample = try? CMSampleBuffer(imageBuffer: pixels, formatDescription: format, sampleTiming: timing)
    else { return nil }
    sample.sampleAttachments[0][.displayImmediately] = true
    return sample
  }
}
