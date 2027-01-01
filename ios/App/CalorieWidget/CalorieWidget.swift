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
    var dark: Bool?
    var date: String // the local day these totals belong to
}

struct Entry: TimelineEntry {
    let date: Date
    let summary: Summary?

    private var today: Summary? { summary?.date == Self.day(date) ? summary : nil }
    var eaten: Int { Int((today?.calories ?? 0).rounded()) }
    var target: Int? { summary?.kcalTarget.map { Int($0) } }
    var left: Int? { target.map { $0 - eaten } }
    var dark: Bool { summary?.dark ?? false }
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
    private func load() -> Summary? {
        UserDefaults(suiteName: appGroup)?.string(forKey: "widgetSummary").flatMap { try? JSONDecoder().decode(Summary.self, from: Data($0.utf8)) }
    }

    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), summary: Summary(calories: 1420, proteinG: 96, carbsG: 130, fatG: 48, date: Entry.day(Date())))
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), summary: load()))
    }

    /// Now, and again at midnight, when the day starts at nothing. The app asks for a new one whenever the diary changes.
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let s = load(), midnight = Calendar.current.startOfDay(for: Date().addingTimeInterval(86_400))
        completion(Timeline(entries: [Entry(date: Date(), summary: s), Entry(date: midnight, summary: s)], policy: .after(midnight.addingTimeInterval(3_600))))
    }
}

// MARK: Home Screen

/// The app's own colours (src/index.css).
private struct Look {
    let back, raised, text, muted, line, green, red: Color

    private static func c(_ hex: UInt32) -> Color {
        Color(red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
    }
    static let paper = Look(back: c(0xF1EBDD), raised: c(0xF8F4EA), text: c(0x1A1A1A), muted: c(0x5C564B), line: c(0xD8CFBC), green: c(0x2F6F5C), red: c(0xB03520))
    static let dark = Look(back: c(0x1C1C1B), raised: c(0x262625), text: c(0xE4E3DF), muted: c(0xA3A29C), line: c(0x2B2B29), green: c(0x6FB7A0), red: c(0xE8796B))
}

struct HomeView: View {
    let entry: Entry
    private var look: Look { entry.dark ? .dark : .paper }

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
        .back(look.back)
    }

    private func button(_ title: String, _ image: String, _ url: String) -> some View {
        Link(destination: URL(string: url)!) {
            HStack(spacing: 6) {
                Image(systemName: image).font(.system(size: 15))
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
            StatsView(entry: entry).widgetURL(URL(string: "calorietracker://chat")).back(.clear)
        } else {
            HomeView(entry: entry)
        }
    }
}

extension View {
    @ViewBuilder func back(_ color: Color) -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            containerBackground(color, for: .widget)
        } else {
            padding(14).background(color)
        }
    }
}

// The kinds stay as they were, so a widget already on a phone goes on working.

struct CalorieWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CalorieWidget", provider: Provider()) { CalorieWidgetView(entry: $0) }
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
                .back(.clear)
        }
        .configurationDisplayName("Camera")
        .description("Opens the camera.")
        .supportedFamilies([.accessoryRectangular])
    }
}

/// A Lock Screen button cannot open a link itself: it leaves the link in the shared group and the app, once open, follows it
/// (AppDelegate.applicationDidBecomeActive).
private func leave(_ url: String) { UserDefaults(suiteName: appGroup)?.set(url, forKey: "pendingWidgetDeepLink") }

@available(iOSApplicationExtension 17.0, *)
struct OpenCameraIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Camera"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { leave("calorietracker://camera"); return .result() }
}

@available(iOSApplicationExtension 17.0, *)
struct OpenChatIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Chat"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { leave("calorietracker://chat"); return .result() }
}

@available(iOSApplicationExtension 17.0, *)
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
            .back(.clear)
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
        if #available(iOSApplicationExtension 17.0, *) { CombinedCalorieWidget() }
    }
}
