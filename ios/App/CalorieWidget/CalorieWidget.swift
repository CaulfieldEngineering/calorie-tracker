import WidgetKit
import SwiftUI
import os

/// Shared App Group container — written by the web layer through
/// WidgetBridgePlugin, read here. Keep in sync with App.entitlements.
private let appGroup = "group.com.caulfieldengineering.calorietracker"
private let summaryKey = "widgetSummary"

/// Logger so Console.app traces show what iOS is asking the widget for.
/// #136 — added because the accessory widgets were rendering blank on
/// Joe's lock screen with no client-side signal of why; the only way
/// to diagnose widget lifecycle from a real device is os.Logger calls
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
    /// Filled portion of the calorie target — clamped to [0, 1] so the
    /// ring / progress reads correctly even on an over-budget day.
    private var calorieProgress: CGFloat {
        guard target > 0 else { return 0 }
        return CGFloat(min(1, max(0, Double(eaten) / Double(target))))
    }

    var body: some View {
        // #136 — every variant ends in .widgetBackground(...). On iOS
        // 17+ that resolves to .containerBackground(_:for: .widget),
        // which iOS REQUIRES on every widget body; without it the
        // widget renders blank. The previous accessoryInlineView was
        // just Text(...).widgetURL(...) with no background modifier,
        // which is what Joe was seeing on his lock screen (empty
        // complication slot after picking the widget). The accessory
        // variants pass .clear so iOS's own lock-screen vibrant
        // backdrop shows through; the home-screen variant fills with
        // the slate-950 brand background.
        switch family {
        case .accessoryInline:
            accessoryInlineView
        case .accessoryCircular:
            accessoryCircularView
        case .accessoryRectangular:
            accessoryRectangularView
        default:
            homeScreenView
        }
    }

    /// systemMedium / systemLarge — the existing rich layout.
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

    // MARK: - Lock-screen accessories (#132 → fixed in #136)

    /// One-line summary for the inline complication slot above the
    /// clock. iOS renders this with the system font in the active
    /// tint; we supply the text only.
    ///
    /// #136 — was rendering blank on Joe's lock screen because the
    /// view never called .widgetBackground. On iOS 17+ that's a
    /// containerBackground violation and the system shows nothing.
    /// Now ends in .widgetBackground(.clear) like the other two
    /// accessory variants.
    private var accessoryInlineView: some View {
        // Comma-grouped numerals match the home-screen widget's
        // typographic feel. Middle dot separator (·) keeps the line
        // scannable in the constrained inline slot.
        Text("\(formatted(eaten)) / \(formatted(target)) kcal · \(remaining >= 0 ? "\(formatted(remaining)) left" : "\(formatted(-remaining)) over")")
            .widgetURL(URL(string: "calorietracker://camera"))
            .widgetBackground(.clear)
    }

    /// Ring gauge for the circular complication — eaten/target as a
    /// filled arc, kcal value (rounded to 100s) at the centre. iOS
    /// 16+ exposes Gauge with .accessoryCircularCapacity which gives
    /// us the platform-native ring style for free; we fall back to a
    /// hand-rolled ZStack on older OSes so the older codepath stays
    /// readable too.
    private var accessoryCircularView: some View {
        Group {
            if #available(iOSApplicationExtension 16.0, *) {
                Gauge(value: calorieProgress) {
                    Text("kcal")
                } currentValueLabel: {
                    Text(compactKcal(eaten))
                }
                .gaugeStyle(.accessoryCircularCapacity)
            } else {
                ZStack {
                    Circle()
                        .stroke(Color.white.opacity(0.25), lineWidth: 3)
                    Circle()
                        .trim(from: 0, to: calorieProgress)
                        .stroke(Color.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Text(compactKcal(eaten))
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                }
                .padding(2)
            }
        }
        .widgetURL(URL(string: "calorietracker://camera"))
        .widgetBackground(.clear)
    }

    /// Small block: kcal in the top row, macros (P/C/F) in the bottom
    /// row. Lock-screen rectangular slot is ~165×60 pt — enough for
    /// two compact lines if we keep typography small + monospaced
    /// numerals.
    private var accessoryRectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(formatted(eaten))
                    .font(.system(size: 18, weight: .bold, design: .rounded))
                Text("/ \(formatted(target)) kcal")
                    .font(.system(size: 10, design: .monospaced))
                    .opacity(0.7)
            }
            HStack(spacing: 8) {
                Text("P \(Int(s?.proteinG ?? 0))")
                Text("C \(Int(s?.carbsG ?? 0))")
                Text("F \(Int(s?.fatG ?? 0))")
            }
            .font(.system(size: 11, design: .monospaced))
            .opacity(0.85)
        }
        .widgetURL(URL(string: "calorietracker://camera"))
        .widgetBackground(.clear)
    }

    // MARK: - Lock-screen accessory helpers

    /// Comma-grouped integer for the numeric labels.
    private func formatted(_ n: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        return f.string(from: NSNumber(value: n)) ?? "\(n)"
    }

    /// "1.4k" style for the circular ring's centre label — keeps the
    /// number readable inside the ~38pt circle even at 4-digit values.
    private func compactKcal(_ n: Int) -> String {
        if n >= 1000 {
            let k = Double(n) / 1000
            return String(format: "%.1fk", k)
        }
        return "\(n)"
    }
}

extension View {
    /// containerBackground is mandatory on iOS 17+ — without it the
    /// widget renders blank in StandBy and (most relevantly for #136)
    /// on the lock screen. iOS 16 doesn't have the API; fall back to
    /// plain .background so the call site stays uniform.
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

    /// Build the family list at runtime so the lock-screen entries are
    /// only registered when running on iOS 16+ (#132). The previous
    /// flat literal couldn't reference `.accessory*` symbols without
    /// breaking older deployment targets.
    private var supportedFamilies: [WidgetFamily] {
        var families: [WidgetFamily] = [.systemLarge, .systemMedium]
        if #available(iOSApplicationExtension 16.0, *) {
            families.append(contentsOf: [
                .accessoryInline,
                .accessoryCircular,
                .accessoryRectangular,
            ])
        }
        return families
    }
}

// MARK: - CameraQuickLaunchWidget (#136 — separate tap-only widget)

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

/// SwiftUI body for the camera-only widget. Three accessory family
/// variants: icon-only circular for the standalone lock-screen slot,
/// icon + label rectangular for the wider slot, and a text+symbol
/// inline that reads as a tap affordance ("📷 Log a meal") in the
/// system font.
struct CameraQuickLaunchView: View {
    @Environment(\.widgetFamily) private var family
    var entry: CameraEntry

    var body: some View {
        Group {
            switch family {
            case .accessoryInline:
                // SF Symbols inside SwiftUI Text concatenation render
                // as a glyph; iOS picks the right weight automatically.
                Text(Image(systemName: "camera.fill")) + Text(" Log a meal")
            case .accessoryCircular:
                ZStack {
                    Circle().stroke(Color.white.opacity(0.25), lineWidth: 1.5)
                    Image(systemName: "camera.fill")
                        .font(.system(size: 22, weight: .semibold))
                }
                .padding(2)
            case .accessoryRectangular:
                HStack(spacing: 8) {
                    Image(systemName: "camera.fill")
                        .font(.system(size: 22, weight: .semibold))
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Log a meal")
                            .font(.system(size: 14, weight: .semibold))
                        Text("Tap to open camera")
                            .font(.system(size: 10))
                            .opacity(0.7)
                    }
                    Spacer(minLength: 0)
                }
            default:
                // Safety: we don't register home-screen families for
                // this widget, but a defensive fallback keeps the body
                // total before SwiftUI's exhaustiveness check.
                Image(systemName: "camera.fill")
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
        .description("Tap to open the camera and log a meal instantly. Lock screen only.")
        .supportedFamilies(cameraSupportedFamilies)
    }

    /// Accessory families only — the data widget already covers home
    /// screen with its Chat + Camera buttons. The camera quick-launch
    /// is purely a lock-screen affordance.
    private var cameraSupportedFamilies: [WidgetFamily] {
        if #available(iOSApplicationExtension 16.0, *) {
            return [.accessoryInline, .accessoryCircular, .accessoryRectangular]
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
