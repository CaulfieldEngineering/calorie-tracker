import UIKit
import Capacitor

/// Capacitor 6+ dropped plugin auto-discovery for app-local plugins; the
/// documented path is a CAPBridgeViewController subclass that registers
/// instances in capacitorDidLoad. Main.storyboard points its view
/// controller at this class.
class CustomViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WidgetBridgePlugin())
        bridge?.registerPluginInstance(PhotoLibraryPlugin())
    }
}
