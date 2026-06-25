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
        // HealthPlugin is app-local like the two above; Capacitor 6+ does not
        // auto-discover these, so it must be registered explicitly or the
        // `Health` bridge is absent at runtime and every health.* call no-ops.
        bridge?.registerPluginInstance(HealthPlugin())
    }
}
