import WidgetKit
import SwiftUI
import os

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

    private var s: Summary? { entry.staleDay ? nil : entry.summary }
    private var eaten: Int { Int(s?.calories ?? 0) }
    private var target: Int { Int(s?.kcalTarget ?? entry.summary?.kcalTarget ?? 2200) }
    private var remaining: Int { target - eaten }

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
        VStack(alignment: .leading, spacing: 2) {
            // #138d — dropped the trailing "N left" / "N over" delta.
            // Joe's call: the eaten / target ratio is enough information
            // for the at-a-glance read; the explicit remaining number
            // was visual noise. Removing the Spacer + trailing Text
            // also lets the headline left-align naturally instead of
            // stretching across the tile.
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
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(URL(string: "calorietracker://chat"))
        .widgetBackground(.clear)
    }

    /// Comma-grouped integer for the numeric labels.
    private func formatted(_ n: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        return f.string(from: NSNumber(value: n)) ?? "\(n)"
    }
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

/// SwiftUI body for the camera-only widget. Rectangular variant
/// designed to pair visually with the CalorieWidget rectangular on
/// its left — same height, same padding. Pure icon, no text — the
/// tile IS the tap target.
///
/// #138c — Joe pushed back on the prior camera-primary composition:
/// "the right widget looks too much like iOS's stock lock-screen
/// camera button." Inverted the hierarchy. Now fork.knife is the
/// primary glyph (the food signal — what Joe is actually logging)
/// with a small camera.fill badge in the bottom-right corner. Reads
/// as "food → tap to photograph" instead of "camera → with a food
/// label." Unambiguously distinct from the iOS-built-in camera
/// shortcut even at lock-screen size.
struct CameraQuickLaunchView: View {
    @Environment(\.widgetFamily) private var family
    var entry: CameraEntry

    var body: some View {
        Group {
            switch family {
            case .accessoryRectangular:
                // ZStack with bottomTrailing alignment composites the
                // camera as a small badge over the fork.knife. Negative
                // offset nudges the badge into the primary glyph's
                // body so the two read as one unified food-photo icon.
                // .foregroundStyle(.primary) hands rendering to iOS —
                // on lock screen the system applies the active wallpaper
                // tint to everything in the .primary style automatically,
                // same treatment Apple's system widgets get.
                ZStack(alignment: .bottomTrailing) {
                    Image(systemName: "fork.knife")
                        .font(.system(size: 34, weight: .bold))
                    Image(systemName: "camera.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .offset(x: -2, y: -2)
                }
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

// MARK: - WidgetBundle (#136 — both widgets co-exist)

/// Bundle entry point. The previous @main lived on CalorieWidget; with
/// two widgets it has to live on the bundle. Both widgets show up in
/// the iOS picker so Joe can pick whichever (or both).
@main
struct CalorieWidgetBundle: WidgetBundle {
    var body: some Widget {
        CalorieWidget()
        CameraQuickLaunchWidget()
    }
}
