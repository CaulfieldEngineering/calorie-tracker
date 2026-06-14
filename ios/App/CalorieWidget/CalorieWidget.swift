import WidgetKit
import SwiftUI
import os
import AppIntents

/// Shared App Group container — written by the web layer through
/// WidgetBridgePlugin, read here. Keep in sync with App.entitlements.
private let appGroup = "group.com.caulfieldengineering.calorietracker"
private let summaryKey = "widgetSummary"

/// Logger so Console.app traces show what iOS is asking the widget for.
/// Added in #136 because the accessory widgets were rendering blank on
/// the lock screen with no client-side signal of why; the only way to
/// diagnose widget lifecycle from a real device is os.Logger calls
/// visible in Console.app while the phone is plugged in.
private let log = Logger(subsystem: "com.caulfieldengineering.calorietracker.widget", category: "widget")

/// Snapshot of today's intake the web app pushes after every change.
struct Summary: Codable {
    var calories: Double
    var proteinG: Double
    var carbsG: Double
    var fatG: Double
    var kcalTarget: Double
    var proteinTarget: Double
    var date: String       // local YYYY-MM-DD the totals belong to
    var updatedAt: Double  // epoch ms
}

struct Entry: TimelineEntry {
    let date: Date
    let summary: Summary?
    /// True when the stored summary is for a previous local day — show
    /// zeros instead of yesterday's totals after midnight.
    let staleDay: Bool
}

/// Shared display computeds (#139). Both CalorieWidgetView and
/// CombinedCalorieWidgetView need the same eaten/target/remaining
/// arithmetic AND the same staleDay→nil shape; centralising here keeps
/// the two render paths in lock-step and means a future "show 0 vs
/// hide entirely" policy change only edits one place.
extension Entry {
    /// nil after midnight (staleDay rolled over) so views render the
    /// "no data yet today" zeros. The original summary stays readable
    /// via `entry.summary` for things that should persist across the
    /// day boundary — currently just the kcal target fallback.
    var displaySummary: Summary? { staleDay ? nil : summary }
    var eatenKcal: Int { Int(displaySummary?.calories ?? 0) }
    var targetKcal: Int {
        Int(displaySummary?.kcalTarget ?? summary?.kcalTarget ?? 2200)
    }
    var remainingKcal: Int { targetKcal - eatenKcal }
}

/// Comma-grouped integer for widget numeric labels. Free function so
/// every widget view body can use it without copy-paste (#139 audit).
private func formattedInt(_ n: Int) -> String {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    return f.string(from: NSNumber(value: n)) ?? "\(n)"
}

private func loadSummary() -> Summary? {
    guard
        let raw = UserDefaults(suiteName: appGroup)?.string(forKey: summaryKey),
        let data = raw.data(using: .utf8)
    else { return nil }
    return try? JSONDecoder().decode(Summary.self, from: data)
}

private func localDateString(_ date: Date = Date()) -> String {
    let f = DateFormatter()
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: date)
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        // Returns the same shape for every family — CalorieWidgetView
        // switches by @Environment(\.widgetFamily) so each family
        // renders its own placeholder layout from this single Entry.
        Entry(date: Date(), summary: Summary(
            calories: 1420, proteinG: 96, carbsG: 130, fatG: 48,
            kcalTarget: 2200, proteinTarget: 160,
            date: localDateString(), updatedAt: 0
        ), staleDay: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        let s = loadSummary()
        log.info("getSnapshot family=\(String(describing: context.family), privacy: .public) hasSummary=\(s != nil, privacy: .public)")
        completion(Entry(date: Date(), summary: s, staleDay: s.map { $0.date != localDateString() } ?? false))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let s = loadSummary()
        log.info("getTimeline family=\(String(describing: context.family), privacy: .public) hasSummary=\(s != nil, privacy: .public)")
        let entry = Entry(date: Date(), summary: s, staleDay: s.map { $0.date != localDateString() } ?? false)
        // Refresh every 30 min as a backstop; the app reloads timelines
        // explicitly whenever data changes.
        let next = Calendar.current.date(byAdding: .minute, value: 30, to: Date())!
        completion(Timeline(entries: [entry], policy: .after(next)))
    }
}

// MARK: - Palette (match the app's slate dark theme)

private let bg = Color(red: 0x02 / 255, green: 0x06 / 255, blue: 0x17 / 255)        // slate-950
private let card = Color(red: 0x1E / 255, green: 0x29 / 255, blue: 0x3B / 255)      // slate-800
private let textPrimary = Color(red: 0xF8 / 255, green: 0xFA / 255, blue: 0xFC / 255)
private let textMuted = Color(red: 0x94 / 255, green: 0xA3 / 255, blue: 0xB8 / 255) // slate-400
private let textFaint = Color(red: 0x64 / 255, green: 0x74 / 255, blue: 0x8B / 255) // slate-500
private let green = Color(red: 0x34 / 255, green: 0xD3 / 255, blue: 0x99 / 255)     // emerald-400
private let rose = Color(red: 0xFB / 255, green: 0x71 / 255, blue: 0x85 / 255)      // rose-400

struct MacroBar: View {
    let label: String
    let value: Double
    let target: Double?
    let tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(label)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(textFaint)
                Spacer()
                Text(target != nil
                     ? "\(Int(value))/\(Int(target!))g"
                     : "\(Int(value))g")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(textMuted)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(card)
                    Capsule()
                        .fill(tint)
                        .frame(width: max(3, geo.size.width * progress))
                }
            }
            .frame(height: 4)
        }
    }

    private var progress: CGFloat {
        guard let t = target, t > 0 else {
            // No explicit target: scale against a loose reference so the
            // bar still conveys magnitude.
            return CGFloat(min(1, value / 300))
        }
        return CGFloat(min(1, value / t))
    }
}

struct ActionButton: View {
    let title: String
    let systemImage: String
    let url: URL

    var body: some View {
        Link(destination: url) {
            HStack(spacing: 6) {
                Image(systemName: systemImage).font(.system(size: 13, weight: .medium))
                Text(title).font(.system(size: 13, weight: .semibold))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(card)
            .foregroundColor(textPrimary)
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }
}

struct CalorieWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var entry: Entry

    // #139 — these are thin aliases over the shared Entry extension so
    // the existing call sites in homeScreenView / accessoryRectangularView
    // read unchanged. Single source of truth lives on Entry.
    private var s: Summary? { entry.displaySummary }
    private var eaten: Int { entry.eatenKcal }
    private var target: Int { entry.targetKcal }
    private var remaining: Int { entry.remainingKcal }

    var body: some View {
        // #138 — accessoryInline + accessoryCircular variants were
        // dropped. Joe's lock-screen layout uses two rectangular
        // widgets side-by-side (CalorieWidget on the left, the
        // CameraQuickLaunch on the right). Inline and circular are
        // less useful for the side-by-side row use case and just
        // added noise to the picker. The home-screen variants
        // (.systemMedium, .systemLarge) stay — Joe might still use
        // the rich layout on the home screen.
        switch family {
        case .accessoryRectangular:
            accessoryRectangularView
        default:
            homeScreenView
        }
    }

    /// systemMedium / systemLarge — the existing rich layout, unchanged.
    private var homeScreenView: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("EATEN")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(textFaint)
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text("\(eaten)")
                            .font(.system(size: 30, weight: .bold, design: .rounded))
                            .foregroundColor(textPrimary)
                        Text("/ \(target)")
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(textFaint)
                    }
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text(remaining >= 0 ? "LEFT" : "OVER")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(textFaint)
                    Text("\(abs(remaining))")
                        .font(.system(size: 30, weight: .bold, design: .rounded))
                        .foregroundColor(remaining >= 0 ? green : rose)
                }
            }

            HStack(spacing: 10) {
                MacroBar(label: "P", value: s?.proteinG ?? 0,
                         target: s?.proteinTarget ?? entry.summary?.proteinTarget, tint: green)
                MacroBar(label: "C", value: s?.carbsG ?? 0, target: nil, tint: Color(red: 0x38/255, green: 0xBD/255, blue: 0xF8/255))
                MacroBar(label: "F", value: s?.fatG ?? 0, target: nil, tint: Color(red: 0xFB/255, green: 0xBF/255, blue: 0x24/255))
            }

            Spacer(minLength: 0)

            HStack(spacing: 8) {
                ActionButton(title: "Chat", systemImage: "bubble.left.fill",
                             url: URL(string: "calorietracker://chat")!)
                ActionButton(title: "Camera", systemImage: "camera.fill",
                             url: URL(string: "calorietracker://camera")!)
            }
        }
        .padding(14)
        .widgetBackground(bg)
    }

    // MARK: - Lock-screen rectangular (#138c — typographic hierarchy polish)

    /// Two-line layout designed to pair with the camera widget on its
    /// right:
    ///   Line 1: bold-rounded "1,240" (kcal punch) + smaller
    ///           "/ 1,700 kcal" + right-side "460 left" muted
    ///   Line 2: rounded "P80 · C189 · F134" with bullets between
    ///           macros so the values are scannable
    /// The whole tile taps through to chat. Rounded design (SF Pro
    /// Rounded) reads as friendlier vs the prior monospaced-numeric
    /// look; Joe's "a little prettier" feedback ask.
    private var accessoryRectangularView: some View {
        // #138f — center both lines. Was left-aligned; Joe's screenshot
        // showed the content hugging the left edge of the tile while
        // the right half sat empty. Centering reads as a more
        // deliberate composition next to the centered camera widget.
        // The HStacks inside use their own horizontal centering by
        // default (sum of children); the outer VStack centers itself
        // within the rectangular tile via the .frame alignment below.
        VStack(alignment: .center, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                // Kcal eaten — the visual anchor of the widget.
                // #138e — green when under daily target, red when over.
                // iOS preserves explicit foregroundStyle hues through
                // the accessory rendering's vibrant overlay; the
                // green/red distinction reads even after the system
                // tint is applied. If a future iOS version flattens
                // these to monochrome, the fallback is a small SF
                // Symbol prefix (checkmark.circle.fill /
                // exclamationmark.triangle.fill) with
                // .symbolRenderingMode(.multicolor) which is the
                // documented robust path for color-survival on
                // accessory widgets.
                Text(formatted(eaten))
                    .font(.system(size: 17, weight: .bold, design: .rounded))
                    .foregroundStyle(remaining >= 0 ? Color.green : Color.red)
                Text(" / \(formatted(target)) kcal")
                    .font(.system(size: 11, weight: .medium, design: .rounded))
                    .opacity(0.7)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            // Macros with bullet separators read as a single line of
            // related values vs the prior space-separated "P80 C189
            // F134" which looked like three disconnected tokens.
            HStack(spacing: 6) {
                Text("P\(Int(s?.proteinG ?? 0))")
                Text("·").opacity(0.45)
                Text("C\(Int(s?.carbsG ?? 0))")
                Text("·").opacity(0.45)
                Text("F\(Int(s?.fatG ?? 0))")
            }
            .font(.system(size: 12, weight: .medium, design: .rounded))
            .opacity(0.85)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
        .widgetURL(URL(string: "calorietracker://chat"))
        .widgetBackground(.clear)
    }

    /// Thin alias over the file-scoped helper so the existing call
    /// sites in this struct keep their familiar shape. #139 audit
    /// extracted the actual NumberFormatter logic to formattedInt(_:)
    /// because CombinedCalorieWidgetView needs the same formatting.
    private func formatted(_ n: Int) -> String { formattedInt(n) }
}

extension View {
    /// containerBackground is mandatory on iOS 17+ — without it the
    /// widget renders blank in StandBy and on the lock screen (#136
    /// regression). iOS 16 doesn't have the API; fall back to plain
    /// .background so the call site stays uniform.
    @ViewBuilder
    func widgetBackground(_ color: Color) -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            self.containerBackground(color, for: .widget)
        } else {
            self.background(color)
        }
    }
}

// MARK: - CalorieWidget (data display)

struct CalorieWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CalorieWidget", provider: Provider()) { entry in
            CalorieWidgetView(entry: entry)
        }
        .configurationDisplayName("Calories Today")
        .description("Calories and macros vs goal, with quick chat and camera.")
        .supportedFamilies(supportedFamilies)
    }

    /// #138 — dropped .accessoryInline and .accessoryCircular. Joe's
    /// preferred lock-screen layout is the rectangular variant
    /// paired with the camera rectangular widget side-by-side. Less
    /// picker noise, no half-supported variants.
    private var supportedFamilies: [WidgetFamily] {
        var families: [WidgetFamily] = [.systemLarge, .systemMedium]
        if #available(iOSApplicationExtension 16.0, *) {
            families.append(.accessoryRectangular)
        }
        return families
    }
}

// MARK: - CameraQuickLaunchWidget (#136, polished in #138)

/// Trivial timeline — the camera widget has no state, just a tap
/// target. One entry, never refreshes.
struct CameraEntry: TimelineEntry {
    let date: Date
}

struct CameraProvider: TimelineProvider {
    func placeholder(in context: Context) -> CameraEntry { CameraEntry(date: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (CameraEntry) -> Void) {
        completion(CameraEntry(date: Date()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<CameraEntry>) -> Void) {
        // .never policy: nothing changes; iOS shouldn't waste cycles
        // calling getTimeline again until the user explicitly removes
        // and re-adds the widget.
        completion(Timeline(entries: [CameraEntry(date: Date())], policy: .never))
    }
}

/// SwiftUI body for the food-log widget. Rectangular variant
/// designed to pair visually with the CalorieWidget rectangular on
/// its left — same height, same padding. Pure icon, no text — the
/// tile IS the tap target.
///
/// #138f — Joe simplified further: "that camera icon is not great
/// with the fork and knife overlaid. Perhaps we just use the fork
/// knife icon and no camera." Dropped the camera.fill badge entirely.
/// The widget is now a single centered fork.knife glyph. The tap
/// target still deep-links to calorietracker://camera; the icon
/// doesn't need to "look like a camera" because tap-the-food-icon =
/// food-log = camera by app convention. Food is the right semantic
/// affordance.
struct CameraQuickLaunchView: View {
    @Environment(\.widgetFamily) private var family
    var entry: CameraEntry

    var body: some View {
        Group {
            switch family {
            case .accessoryRectangular:
                // Single centered fork.knife. .foregroundStyle(.primary)
                // hands rendering to iOS so the lock-screen wallpaper
                // tint is applied automatically — same treatment Apple's
                // system widgets get.
                Image(systemName: "fork.knife")
                    .font(.system(size: 36, weight: .bold))
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            default:
                // Safety: we don't register other families for this
                // widget, but a defensive fallback keeps the body
                // total before SwiftUI's exhaustiveness check.
                Image(systemName: "fork.knife")
            }
        }
        .widgetURL(URL(string: "calorietracker://camera"))
        .widgetBackground(.clear)
    }
}

struct CameraQuickLaunchWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CameraQuickLaunchWidget", provider: CameraProvider()) { entry in
            CameraQuickLaunchView(entry: entry)
        }
        .configurationDisplayName("Camera Quick Log")
        // #138-follow-up — dropped redundant "Lock screen only" tail;
        // iOS already filters the picker by supported families so the
        // user only sees this widget in the slots where it's actually
        // available. Description stays focused on the action.
        .description("Open the camera and log a meal in one tap.")
        .supportedFamilies(cameraSupportedFamilies)
    }

    /// #138 — rectangular only. Paired side-by-side with CalorieWidget
    /// rectangular makes "one nice full-width setup" per Joe's spec.
    /// Inline + circular dropped along with their counterparts on
    /// CalorieWidget.
    private var cameraSupportedFamilies: [WidgetFamily] {
        if #available(iOSApplicationExtension 16.0, *) {
            return [.accessoryRectangular]
        }
        return []
    }
}

// MARK: - App Intents (#139d — Plan C, App Group handoff)

/// Joe's screenshot of build 1.0.18 showed the combined widget
/// rendering but the buttons not firing. The OpenURLIntent path
/// `return .result(opensIntent: OpenURLIntent(url))` apparently
/// doesn't actually trigger a URL-open on the lock-screen — the
/// `opensIntent` slot is for chaining intents into Shortcuts, not for
/// "open this URL right now from a widget Button." Apple's docs
/// don't clearly distinguish.
///
/// Switching to the App Group handoff pattern that's known to work:
///   1. perform() writes the target deep-link to shared UserDefaults
///   2. openAppWhenRun = true brings the main app forward
///   3. AppDelegate.applicationDidBecomeActive (in the host app)
///      reads + clears the marker and dispatches the URL through
///      ApplicationDelegateProxy → Capacitor URL plugin → JS handler
///
/// Side benefits:
///   • Drops the iOS 18 gate back to iOS 17 (no more OpenURLIntent,
///     so no more extension-API-restriction surprise)
///   • Works on iOS 17 too — Joe's iOS 17 holdouts (if any) regain
///     access to the combined widget
///   • UserDefaults write is a clear observable side-effect for
///     diagnosing widget Button dispatch in the future (if perform()
///     runs the key gets set; if not, no key)

@available(iOSApplicationExtension 17.0, *)
struct OpenCameraIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Camera"
    static let openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        writePendingDeepLink("calorietracker://camera")
        return .result()
    }
}

@available(iOSApplicationExtension 17.0, *)
struct OpenChatIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Chat"
    static let openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        writePendingDeepLink("calorietracker://chat")
        return .result()
    }
}

/// Shared between both intents. Logged so widget extension lifecycle
/// shows up in Console.app traces if a tap dispatch ever fails.
private func writePendingDeepLink(_ url: String) {
    log.info("widget intent → pending deep link: \(url, privacy: .public)")
    UserDefaults(suiteName: appGroup)?.set(url, forKey: "pendingWidgetDeepLink")
}

// MARK: - CombinedCalorieWidget (#139 — stats + camera in one tile)

/// Joe's "full width + centered" combined view. iOS 17+ (needs the
/// Button(intent:) initializer). The intents themselves write a
/// deep-link marker to App Group UserDefaults; the main app's
/// AppDelegate drains the marker on next foreground transition. See
/// the App Intents section below for the full handoff rationale.
///
/// Layout: HStack with two equal-width Button regions split by a thin
/// Divider. Left half = stats (tap → chat), right half = fork.knife
/// (tap → camera). Each Button uses .plain style so it doesn't pick up
/// system blue tint; lock-screen vibrant rendering tints the glyphs +
/// text uniformly.
@available(iOSApplicationExtension 17.0, *)
struct CombinedCalorieWidgetView: View {
    @Environment(\.widgetFamily) private var family
    var entry: Entry

    var body: some View {
        Group {
            switch family {
            case .accessoryRectangular:
                // #139d — reproportion: stats greedy, icon fixed at
                // ~50pt. The prior 50/50 split (both halves maxWidth:
                // .infinity) gave the stats only ~82pt, which truncated
                // the macros line to "P80 · C1... · F1...". The fork.
                // knife icon only needs ~26pt + padding; pinning it to
                // 50pt frees ~30pt for the stats side and the full
                // "P80 · C189 · F134" string fits.
                HStack(spacing: 4) {
                    // Left half — stats, tap → chat. greedy width.
                    Button(intent: OpenChatIntent()) {
                        VStack(alignment: .center, spacing: 1) {
                            HStack(alignment: .firstTextBaseline, spacing: 0) {
                                Text(formattedInt(entry.eatenKcal))
                                    .font(.system(size: 14, weight: .bold, design: .rounded))
                                    .foregroundStyle(entry.remainingKcal >= 0 ? Color.green : Color.red)
                                Text(" / \(formattedInt(entry.targetKcal))")
                                    .font(.system(size: 10, weight: .medium, design: .rounded))
                                    .opacity(0.7)
                            }
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                            // Single Text (not HStack of three) so
                            // .minimumScaleFactor scales the full
                            // string uniformly instead of letting iOS
                            // truncate one cell while others fit.
                            Text(macrosLine)
                                .font(.system(size: 10, weight: .medium, design: .rounded))
                                .opacity(0.85)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                    .buttonStyle(.plain)

                    // Vertical divider — subtle, just enough to separate
                    // the two tap regions visually. Rectangle (vs SwiftUI's
                    // Divider()) lets us control opacity directly so it
                    // doesn't compete with the foreground glyphs.
                    Rectangle()
                        .fill(Color.primary.opacity(0.2))
                        .frame(width: 1)

                    // Right half — food glyph, tap → camera. Fixed
                    // width so it doesn't claim half the tile.
                    Button(intent: OpenCameraIntent()) {
                        Image(systemName: "fork.knife")
                            .font(.system(size: 26, weight: .bold))
                            .foregroundStyle(.primary)
                            .frame(width: 50, height: 50)
                    }
                    .buttonStyle(.plain)
                }
            default:
                // Safety fallback; we only register .accessoryRectangular
                // but SwiftUI's switch exhaustiveness needs a default.
                Image(systemName: "fork.knife")
            }
        }
        .widgetBackground(.clear)
    }

    /// Single-string macros line (#139d) — "P80 · C189 · F134". Built
    /// as one Text so minimumScaleFactor scales the whole line
    /// uniformly when horizontal room is tight. The prior HStack-of-
    /// three approach let iOS truncate individual cells while others
    /// fit (Joe's "P80 · C1... · F1..." truncation).
    private var macrosLine: String {
        let p = Int(entry.displaySummary?.proteinG ?? 0)
        let c = Int(entry.displaySummary?.carbsG ?? 0)
        let f = Int(entry.displaySummary?.fatG ?? 0)
        return "P\(p) · C\(c) · F\(f)"
    }
}

@available(iOSApplicationExtension 17.0, *)
struct CombinedCalorieWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CombinedCalorieWidget", provider: Provider()) { entry in
            CombinedCalorieWidgetView(entry: entry)
        }
        .configurationDisplayName("Calories + Camera")
        .description("Stats and a tap-to-log camera, side by side in one tile.")
        .supportedFamilies([.accessoryRectangular])
    }
}

// MARK: - WidgetBundle (#136 — three widgets co-exist as of #139)

/// Bundle entry point. iOS 17+ users see all three widgets in the
/// picker; iOS 16 users see two (CalorieWidget +
/// CameraQuickLaunchWidget) because the combined variant relies on
/// the iOS 17 Button(intent:) initializer. #139d switched the intent
/// dispatch from OpenURLIntent (which was iOS-18-only in extensions
/// AND didn't actually dispatch the URL — see CI run 27484325904 +
/// Joe's screenshot of build 1.0.18) to an App Group UserDefaults
/// marker drained by AppDelegate.applicationDidBecomeActive.
@main
struct CalorieWidgetBundle: WidgetBundle {
    var body: some Widget {
        CalorieWidget()
        CameraQuickLaunchWidget()
        if #available(iOSApplicationExtension 17.0, *) {
            CombinedCalorieWidget()
        }
    }
}
