import WidgetKit
import SwiftUI

/// Shared App Group container — written by the web layer through
/// WidgetBridgePlugin, read here. Keep in sync with App.entitlements.
private let appGroup = "group.com.caulfieldengineering.calorietracker"
private let summaryKey = "widgetSummary"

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
        Entry(date: Date(), summary: Summary(
            calories: 1420, proteinG: 96, carbsG: 130, fatG: 48,
            kcalTarget: 2200, proteinTarget: 160,
            date: localDateString(), updatedAt: 0
        ), staleDay: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        let s = loadSummary()
        completion(Entry(date: Date(), summary: s, staleDay: s.map { $0.date != localDateString() } ?? false))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let s = loadSummary()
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
    var entry: Entry

    private var s: Summary? { entry.staleDay ? nil : entry.summary }
    private var eaten: Int { Int(s?.calories ?? 0) }
    private var target: Int { Int(s?.kcalTarget ?? entry.summary?.kcalTarget ?? 2200) }
    private var remaining: Int { target - eaten }

    var body: some View {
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
}

extension View {
    /// containerBackground is mandatory on iOS 17+, unavailable before.
    @ViewBuilder
    func widgetBackground(_ color: Color) -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            self.containerBackground(color, for: .widget)
        } else {
            self.background(color)
        }
    }
}

@main
struct CalorieWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CalorieWidget", provider: Provider()) { entry in
            CalorieWidgetView(entry: entry)
        }
        .configurationDisplayName("Calories Today")
        .description("Calories and macros vs goal, with quick chat and camera.")
        .supportedFamilies([.systemLarge, .systemMedium])
    }
}
