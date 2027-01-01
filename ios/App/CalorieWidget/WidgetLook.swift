// What all our widgets share: the colours, which are the house style's tokens, and Appearance in Edit Widget.
// The same file is in the HQ, Calories and Calendar apps. Change it in one and copy it to the others.

import AppIntents
import SwiftUI
import WidgetKit

enum Appearance: String, CaseIterable {
    case automatic = "Automatic", light = "Light", dark = "Dark"
}

struct AppearanceIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Appearance"

    /// Kept as its name: in the iOS 26.5 simulator a widget is given an AppEnum's default, whatever was picked.
    @Parameter(title: "Appearance", optionsProvider: Choices())
    var choice: String?
    var appearance: Appearance { choice.flatMap(Appearance.init) ?? .automatic }

    struct Choices: DynamicOptionsProvider {
        func results() async throws -> [String] { Appearance.allCases.map(\.rawValue) }
        func defaultResult() async -> String? { Appearance.automatic.rawValue }
    }

    /// The Lock Screen colours its widgets itself, so there is nothing to choose there.
    static var parameterSummary: some ParameterSummary {
        When(widgetFamily: .oneOf, [.accessoryCircular, .accessoryRectangular, .accessoryInline]) {
            Summary()
        } otherwise: {
            Summary { \.$choice }
        }
    }
}

struct Look: Equatable {
    var dark = false
    /// The tinted and clear Home Screens turn every solid colour white, so there what recedes is see-through instead.
    var flat = false

    private func pick(_ light: UInt32, _ dark: UInt32, flat opacity: Double) -> Color {
        if flat { return .white.opacity(opacity) }
        let hex = self.dark ? dark : light
        return Color(.sRGB, red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
    }
    var back: Color { pick(0xF1EBDD, 0x1C1C1B, flat: 0) }
    var raised: Color { pick(0xF8F4EA, 0x262625, flat: 0.15) }
    var text: Color { pick(0x1A1A1A, 0xE4E3DF, flat: 1) }
    var muted: Color { pick(0x5C564B, 0xA3A29C, flat: 0.75) }
    var green: Color { pick(0x2F6F5C, 0x6FB7A0, flat: 1) }
    var red: Color { pick(0xB03520, 0xE8796B, flat: 1) }
}

private struct LookKey: EnvironmentKey { static let defaultValue = Look() }
extension EnvironmentValues {
    var look: Look {
        get { self[LookKey.self] }
        set { self[LookKey.self] = newValue }
    }
}

private struct Dressed: ViewModifier {
    @Environment(\.colorScheme) private var phone
    @Environment(\.widgetRenderingMode) private var mode
    let appearance: Appearance

    func body(content: Content) -> some View {
        let look = Look(dark: appearance == .automatic ? phone == .dark : appearance == .dark, flat: mode != .fullColor)
        content.environment(\.look, look).containerBackground(look.back, for: .widget)
    }
}

extension View {
    /// The widget's background, and the colours for what is on it (`@Environment(\.look)`).
    func dressed(_ appearance: Appearance) -> some View { modifier(Dressed(appearance: appearance)) }
}
