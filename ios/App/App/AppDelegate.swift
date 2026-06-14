import UIKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // #139d — drain pending widget deep-link.
        //
        // The lock-screen Combined widget's Button(intent:) targets fire
        // OpenChatIntent / OpenCameraIntent. Those intents can't call
        // UIApplication.shared directly (extension API restriction), so
        // they write the target URL to App Group UserDefaults under
        // "pendingWidgetDeepLink" and set openAppWhenRun=true. iOS then
        // brings this app forward; applicationDidBecomeActive fires;
        // we read + clear + dispatch through ApplicationDelegateProxy
        // so Capacitor's URL plugin emits the same appUrlOpen event the
        // JS app already handles for calorietracker:// schemes.
        //
        // Runs on every foreground transition. Cheap when no key is set.
        let appGroup = "group.com.caulfieldengineering.calorietracker"
        let key = "pendingWidgetDeepLink"
        if let store = UserDefaults(suiteName: appGroup),
           let raw = store.string(forKey: key),
           let url = URL(string: raw) {
            store.removeObject(forKey: key)
            _ = ApplicationDelegateProxy.shared.application(application, open: url, options: [:])
        }
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
