internal import NitroModules
internal import UIKit

final class HybridDevice: HybridDeviceSpec {
  static var isPhone: Bool {
    return UIDevice.current.userInterfaceIdiom == .phone
  }

  static var scale: Double {
    return UITraitCollection.current.displayScale
  }
}
