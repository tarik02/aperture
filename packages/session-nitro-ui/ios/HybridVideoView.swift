internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridVideoView: HybridVideoViewSpec {
  typealias AllowedChildrenType = Never

  let view = FrameView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  func setTrack(track: (any HybridTrackSpec)?) throws {
    view.track = track as? HybridTrack
  }
}
