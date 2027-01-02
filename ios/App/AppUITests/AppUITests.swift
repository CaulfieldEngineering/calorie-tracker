// Taps through the app on a simulated iPhone, against the made-up home server (test/ci-server.mjs). The workflow runs these one
// at a time, and looks into Apple Health between them (HealthChecks).

import XCTest

final class AppUITests: XCTestCase {
    let app = XCUIApplication()

    override func setUp() { continueAfterFailure = false }

    func control(_ what: String) {
        let done = expectation(description: what)
        URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:4595/" + what)!) { _, _, _ in done.fulfill() }.resume()
        wait(for: [done], timeout: 20)
    }

    func shot(_ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    /// The thing with this name that can be tapped: the other tabs stay in the page while they are out of sight.
    func find(_ name: String, _ kind: XCUIElement.ElementType = .any, begins: Bool = false, _ seconds: Double = 15) -> XCUIElement {
        let q = app.webViews.descendants(matching: kind).matching(NSPredicate(format: begins ? "label BEGINSWITH %@" : "label == %@", name))
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            if let e = q.allElementsBoundByIndex.last(where: { $0.exists && $0.isHittable }) {
                // A touch sent the instant a page appears is taken as a long press on a busy build machine, or is lost.
                Thread.sleep(forTimeInterval: 1)
                if e.exists && e.isHittable { return e }
            }
            Thread.sleep(forTimeInterval: 0.3)
        }
        shot("failed")
        print(app.debugDescription)
        XCTFail("not on the screen: \(name)")
        return q.firstMatch
    }

    func tap(_ name: String, _ kind: XCUIElement.ElementType = .button, begins: Bool = false) { find(name, kind, begins: begins).tap() }

    func say(_ text: String) {
        tap("Chat")
        let box = find("Message", .textView)
        box.tap()
        box.typeText(text)
        Thread.sleep(forTimeInterval: 1)
        shot("keyboard")
        XCTAssertFalse(app.buttons["Diary"].exists, "the tabs make room for the keyboard")
        XCTAssertGreaterThan(find("Chat", .staticText).frame.minY, 40, "the title stays under the clock")
        tap("Send")
    }

    /// A swipe moves the page: what was in sight is higher up than before.
    func scrolls(_ what: String) {
        let e = find(what, .staticText), was = e.frame.minY
        app.swipeUp()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertLessThan(e.frame.minY, was - 30, "the page scrolls under the finger: \(what)")
        shot("scrolled-\(what)")
    }

    func yes() {
        let ok = app.alerts.buttons["Ok"]
        XCTAssertTrue(ok.waitForExistence(timeout: 8))
        ok.tap()
    }

    func test1Connect() {
        app.launch()
        let start = Date()
        _ = find("Message", .textView, 90) // the first page on a busy build machine can take longer than any after it
        print("CHECK first page after \(Int(Date().timeIntervalSince(start))) s")
        shot("chat")
        tap("Diary")
        _ = find("Water", .button)
        shot("diary")
        Thread.sleep(forTimeInterval: 10) // a page that fell over would be back on Chat by now
        _ = find("Water", .button)
        shot("diary-still")
        tap("Settings")
        _ = find("Calories a day 1900", .button, begins: true)
        shot("settings")
        tap("Apple Health", begins: true)
        tap("Connect")
        let places = [app, XCUIApplication(bundleIdentifier: "com.apple.HealthPrivacyService")]
        let end = Date().addingTimeInterval(40)
        var on = false, done = false
        while Date() < end && !done {
            for p in places where !done {
                let all = p.descendants(matching: .any).matching(NSPredicate(format: "label IN {'Turn On All', 'Turn All Categories On'}")).firstMatch
                if !on, all.exists, all.isHittable { shot("health-sheet"); all.tap(); on = true }
                let allow = p.buttons["Allow"]
                if on, allow.exists, allow.isEnabled, allow.isHittable { allow.tap(); done = true }
            }
            Thread.sleep(forTimeInterval: 0.4)
        }
        if !done { shot("failed"); print(app.debugDescription); print(places[1].debugDescription) }
        XCTAssertTrue(done, "the Apple Health sheet")
        _ = find("Up to date", .any, 40)
        shot("health")
    }

    func test2Change() {
        app.launch()
        say("test cracker 95 cal")
        _ = find("Test Cracker", .any, begins: true)
        shot("chat-logged")
        tap("Chat", .staticText) // beside the field: the keyboard goes, the tabs are back
        tap("Diary")
        tap("Greek Yogurt", begins: true)
        scrolls("Meal")
        tap("Delete")
        yes()
        tap("Turkey and Swiss", begins: true)
        app.swipeDown()
        tap("Edit")
        let box = find("Calories", .textField)
        box.tap()
        box.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 8) + "500")
        shot("edit")
        tap("Save")
        tap("Back")
        Thread.sleep(forTimeInterval: 6)
        shot("diary-changed")
    }

    func test3Away() {
        control("stop")
        app.launch()
        say("night soup 210 cal")
        _ = find("Waiting to send", .any)
        shot("away-chat")
        app.terminate()
        app.launch()
        tap("Diary")
        shot("away-diary")
        tap("Settings")
        tap("Changes", begins: true)
        shot("away-waiting")
    }

    func test4Back() {
        control("start")
        app.launch()
        tap("Diary")
        Thread.sleep(forTimeInterval: 8)
        scrolls("Energy")
        _ = find("Night Soup", .button, begins: true, 40)
        Thread.sleep(forTimeInterval: 8)
        shot("back-diary")
    }

    func test6Water() {
        app.launch()
        tap("Diary")
        tap("Water")
        tap("12 oz")
        _ = find("Added here", .any, begins: true)
        Thread.sleep(forTimeInterval: 8)
        _ = find("29", .any, 30) // 12 here and 16.9 from the bottle
        shot("water")
    }

    /// The bottle's reading was taken out of Apple Health, and what was added here is deleted here.
    func test7WaterGone() {
        app.launch()
        tap("Diary")
        Thread.sleep(forTimeInterval: 8)
        tap("Water")
        _ = find("12", .any, 30)
        shot("water-bottle-gone")
    }

    func test5Weight() {
        app.launch()
        tap("Diary")
        _ = find("Weight 187.4 lb", .any, begins: true, 30)
        shot("diary-weight")
        tap("Settings")
        tap("Dark", .switch)
        shot("settings-dark")
        tap("Diary")
        shot("diary-dark")
        tap("Chat")
        shot("chat-dark")
    }
}
