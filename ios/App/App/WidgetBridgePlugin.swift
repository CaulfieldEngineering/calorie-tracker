import Foundation
import Capacitor
import WidgetKit

/// Bridge between the web layer and the home-screen widget.
///
/// The web app (loaded remotely from Vercel — the Capacitor bridge is
/// injected into remote content) calls `updateSummary` with a JSON string
/// of today's totals. We stash it in the shared App Group container and
/// poke WidgetKit to re-render. See src/lib/widget-bridge.ts for the JS side.
@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "updateSummary", returnType: CAPPluginReturnPromise)
    ]

    private static let appGroup = "group.com.caulfieldengineering.calorietracker"
    private static let summaryKey = "widgetSummary"

    @objc func updateSummary(_ call: CAPPluginCall) {
        guard let summary = call.getString("summary") else {
            call.reject("summary (JSON string) is required")
            return
        }
        guard let defaults = UserDefaults(suiteName: Self.appGroup) else {
            call.reject("app group unavailable")
            return
        }
        defaults.set(summary, forKey: Self.summaryKey)
        if #available(iOS 14.0, *) {
            WidgetCenter.shared.reloadAllTimelines()
        }
        call.resolve()
    }
}
