// What the page tells the phone: today's totals for the widgets (src/lib/widget-bridge.ts), and whether the app is dark, so the
// status bar, the keyboard and the date wheels match it (src/lib/settings.ts).

import Capacitor
import Foundation
import WidgetKit

@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "updateSummary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setDark", returnType: CAPPluginReturnPromise),
    ]

    @objc func updateSummary(_ call: CAPPluginCall) {
        guard let summary = call.getString("summary"), let shared = UserDefaults(suiteName: "group.com.caulfieldengineering.calorietracker") else {
            return call.reject("no summary, or no shared group")
        }
        shared.set(summary, forKey: "widgetSummary")
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    @objc func setDark(_ call: CAPPluginCall) {
        let dark = call.getBool("dark") ?? false
        DispatchQueue.main.async { [weak self] in
            let view = self?.bridge?.viewController?.view
            view?.window?.overrideUserInterfaceStyle = dark ? .dark : .light
            view?.backgroundColor = dark ? UIColor(red: 0.110, green: 0.110, blue: 0.106, alpha: 1) : UIColor(red: 0.945, green: 0.922, blue: 0.867, alpha: 1)
            self?.bridge?.viewController?.setNeedsStatusBarAppearanceUpdate()
            call.resolve()
        }
    }
}
