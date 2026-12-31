internal import AVFoundation
internal import LiveKitWebRTC
internal import UIKit

/** Shows frames from the thread that decodes them: the one that draws the app has no part in it. */
final class FrameView: UIView, LKRTCVideoRenderer {
  override class var layerClass: AnyClass { return AVSampleBufferDisplayLayer.self }

  private let buffers = PixelBuffers()
  private var show: (CMSampleBuffer) -> Void = { _ in }

  var track: HybridTrack? {
    didSet {
      guard track !== oldValue else { return }
      oldValue?.hide(self)
      if window != nil {
        track?.show(self)
      }
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    guard let display = layer as? AVSampleBufferDisplayLayer else { return }
    // The view has the shape of the picture, but for a pixel or two.
    display.videoGravity = .resize
    // The system throws away what a layer had to show as the app goes to the background.
    if #available(iOS 17.0, *) {
      let frames = display.sampleBufferRenderer
      show = { frame in
        if frames.status == .failed || frames.requiresFlushToResumeDecoding {
          frames.flush()
        }
        frames.enqueue(frame)
      }
    } else {
      show = { frame in
        if display.status == .failed || display.requiresFlushToResumeDecoding {
          display.flush()
        }
        display.enqueue(frame)
      }
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("Not made from a storyboard")
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      track?.hide(self)
    } else {
      track?.show(self)
    }
  }

  func setSize(_ size: CGSize) {}

  func renderFrame(_ frame: LKRTCVideoFrame?) {
    guard let frame, let shown = buffers.pixels(of: frame).flatMap(CMSampleBuffer.shownAtOnce) else { return }
    show(shown)
  }
}
