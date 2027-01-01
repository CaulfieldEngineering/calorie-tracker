// The widgets: today's calories and macros on the Home Screen and the Lock Screen, with a way into the chat and the camera.
// The page hands over today's totals (src/lib/widget-bridge.ts -> WidgetBridgePlugin -> the shared group below). A target is
// shown only when one is set; yesterday's totals are never shown as today's.

import AppIntents
import SwiftUI
import WidgetKit

private let appGroup = "group.com.caulfieldengineering.calorietracker"

struct Summary: Codable {
    var calories: Double
    var proteinG: Double
    var carbsG: Double
    var fatG: Double
    var kcalTarget: Double?
    var proteinTarget: Double?
    var date: String // the local day these totals belong to
}

struct Entry: TimelineEntry {
    let date: Date
    let summary: Summary?
    var appearance = Appearance.automatic

    private var today: Summary? { summary?.date == Self.day(date) ? summary : nil }
    var eaten: Int { Int((today?.calories ?? 0).rounded()) }
    var target: Int? { summary?.kcalTarget.map { Int($0) } }
    var left: Int? { target.map { $0 - eaten } }
    /// Protein, carbs, fat.
    var macros: [(name: String, grams: Int, target: Int?)] {
        [("Protein", Int((today?.proteinG ?? 0).rounded()), summary?.proteinTarget.map { Int($0) }),
         ("Carbs", Int((today?.carbsG ?? 0).rounded()), nil),
         ("Fat", Int((today?.fatG ?? 0).rounded()), nil)]
    }

    static func day(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }
}

private func grouped(_ n: Int) -> String { n.formatted(.number.grouping(.automatic)) }

struct Provider: TimelineProvider {
    func load() -> Summary? {
        UserDefaults(suiteName: appGroup)?.string(forKey: "widgetSummary").flatMap { try? JSONDecoder().decode(Summary.self, from: Data($0.utf8)) }
    }

    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), summary: Summary(calories: 1420, proteinG: 96, carbsG: 130, fatG: 48, date: Entry.day(Date())))
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), summary: load()))
    }

    /// Now, and again at midnight, when the day starts at nothing. The app asks for a new one whenever the diary changes.
    func timeline(_ appearance: Appearance = .automatic) -> Timeline<Entry> {
        let s = load(), midnight = Calendar.current.startOfDay(for: Date().addingTimeInterval(86_400))
        return Timeline(entries: [Date(), midnight].map { Entry(date: $0, summary: s, appearance: appearance) }, policy: .after(midnight.addingTimeInterval(3_600)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) { completion(timeline()) }
}

/// The same, for the widget that has Appearance in Edit Widget.
struct DressedProvider: AppIntentTimelineProvider {
    private let plain = Provider()

    func placeholder(in context: Context) -> Entry { plain.placeholder(in: context) }

    func snapshot(for setting: AppearanceIntent, in context: Context) async -> Entry {
        Entry(date: Date(), summary: plain.load(), appearance: setting.appearance)
    }

    func timeline(for setting: AppearanceIntent, in context: Context) async -> Timeline<Entry> { plain.timeline(setting.appearance) }
}

// MARK: Home Screen

struct HomeView: View {
    @Environment(\.look) private var look
    let entry: Entry

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(grouped(entry.eaten)).font(.system(size: 30, weight: .semibold)).foregroundColor(look.text)
                Text("kcal").font(.system(size: 13)).foregroundColor(look.muted)
                Spacer(minLength: 8)
                if let left = entry.left, let target = entry.target {
                    Text("\(grouped(abs(left))) \(left >= 0 ? "left of" : "over") \(grouped(target))")
                        .font(.system(size: 13)).foregroundColor(left >= 0 ? look.muted : look.red)
                }
            }
            .lineLimit(1).minimumScaleFactor(0.7)
            HStack(spacing: 0) {
                ForEach(entry.macros, id: \.name) { m in
                    VStack(alignment: .leading, spacing: 1) {
                        Text(m.name).font(.system(size: 13)).foregroundColor(look.muted)
                        Text(m.target.map { "\(m.grams) of \($0) g" } ?? "\(m.grams) g").font(.system(size: 15)).foregroundColor(look.text)
                    }
                    .lineLimit(1).minimumScaleFactor(0.7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                button("Chat", "bubble.left", "calorietracker://chat")
                button("Camera", "camera", "calorietracker://camera")
            }
        }
    }

    private func button(_ title: String, _ image: String, _ url: String) -> some View {
        Link(destination: URL(string: url)!) {
            HStack(spacing: 6) {
                Image(systemName: image).font(.system(size: 15)).foregroundColor(look.green).widgetAccentable()
                Text(title).font(.system(size: 15))
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(look.raised)
            .foregroundColor(look.text)
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }
}

// MARK: Lock Screen (the phone colours these itself)

struct StatsView: View {
    let entry: Entry
    var size: CGFloat = 17

    var body: some View {
        VStack(spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(grouped(entry.eaten)).font(.system(size: size, weight: .semibold))
                Text(entry.target.map { " of \(grouped($0))" } ?? " kcal").font(.system(size: size - 5)).opacity(0.7)
            }
            Text(zip(["P", "C", "F"], entry.macros).map { "\($0)\($1.grams)" }.joined(separator: " · ")).font(.system(size: 12)).opacity(0.85)
        }
        .lineLimit(1).minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct CalorieWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: Entry

    var body: some View {
        if family == .accessoryRectangular {
            StatsView(entry: entry).widgetURL(URL(string: "calorietracker://chat")).containerBackground(.clear, for: .widget)
        } else {
            HomeView(entry: entry).dressed(entry.appearance)
        }
    }
}

// The kinds stay as they were, so a widget already on a phone goes on working.

struct CalorieWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "CalorieWidget", intent: AppearanceIntent.self, provider: DressedProvider()) { CalorieWidgetView(entry: $0) }
            .configurationDisplayName("Today")
            .description("Calories and macros, chat and camera.")
            .supportedFamilies([.systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct CameraQuickLaunchWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CameraQuickLaunchWidget", provider: Provider()) { _ in
            Image(systemName: "fork.knife").font(.system(size: 34, weight: .semibold))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .widgetURL(URL(string: "calorietracker://camera"))
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Camera")
        .description("Opens the camera.")
        .supportedFamilies([.accessoryRectangular])
    }
}

/// A Lock Screen button cannot open a link itself: it leaves the link in the shared group and the app, once open, follows it
/// (AppDelegate.applicationDidBecomeActive).
private func leave(_ url: String) { UserDefaults(suiteName: appGroup)?.set(url, forKey: "pendingWidgetDeepLink") }

struct OpenCameraIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Camera"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { leave("calorietracker://camera"); return .result() }
}

struct OpenChatIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Chat"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { leave("calorietracker://chat"); return .result() }
}

struct CombinedCalorieWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CombinedCalorieWidget", provider: Provider()) { entry in
            HStack(spacing: 4) {
                Button(intent: OpenChatIntent()) { StatsView(entry: entry, size: 15) }.buttonStyle(.plain)
                Rectangle().fill(Color.primary.opacity(0.2)).frame(width: 1)
                Button(intent: OpenCameraIntent()) {
                    Image(systemName: "fork.knife").font(.system(size: 26, weight: .semibold)).frame(width: 50, height: 50)
                }
                .buttonStyle(.plain)
            }
            .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Today and camera")
        .description("Calories and macros beside the camera.")
        .supportedFamilies([.accessoryRectangular])
    }
}

@main
struct CalorieWidgetBundle: WidgetBundle {
    var body: some Widget {
        CalorieWidget()
        CameraQuickLaunchWidget()
        CombinedCalorieWidget()
    }
}
