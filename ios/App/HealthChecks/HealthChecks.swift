// Runs inside the app on a simulated iPhone: what Apple Health holds is compared with what the home server holds, entry by
// entry. Also draws the widget, with and without a target.

import HealthKit
import SwiftUI
import XCTest

final class HealthChecks: XCTestCase {
    let store = HKHealthStore()

    func entries() async throws -> [String: Double] {
        let (d, _) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:4595/entries")!)
        let list = try JSONSerialization.jsonObject(with: d) as! [[String: Any]]
        return Dictionary(uniqueKeysWithValues: list.map { ($0["id"] as! String, $0["kcal"] as! Double) })
    }

    func samples(_ type: HKSampleType) async throws -> [HKSample] {
        try await withCheckedThrowingContinuation { go in
            let mine = HKQuery.predicateForObjects(withMetadataKey: "ct_entry_id")
            store.execute(HKSampleQuery(sampleType: type, predicate: mine, limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, s, e in
                if let e { go.resume(throwing: e) } else { go.resume(returning: s ?? []) }
            })
        }
    }

    func testHealthHoldsEachEntryOnce() async throws {
        let energy = HKQuantityType(.dietaryEnergyConsumed)
        var want: [String: Double] = [:], have: [String] = [], kcal: [String: Double] = [:], loose = 0
        for _ in 0..<40 {
            want = try await entries()
            let foods = try await samples(HKCorrelationType(.food)).compactMap { $0 as? HKCorrelation }
            have = foods.map { $0.metadata?["ct_entry_id"] as? String ?? "?" }
            kcal = [:]
            for f in foods {
                for q in f.objects(for: energy) { kcal[f.metadata?["ct_entry_id"] as? String ?? "?", default: 0] += (q as! HKQuantitySample).quantity.doubleValue(for: .kilocalorie()) }
            }
            loose = try await samples(energy).count
            if have.sorted() == want.keys.sorted(), want.allSatisfy({ abs((kcal[$0.key] ?? -1) - $0.value) < 0.5 }), loose == want.count { break }
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
        print("CHECK entries \(want.count), in Health \(have.count), different ones \(Set(have).count), energy samples \(loose)")
        XCTAssertGreaterThan(want.count, 20)
        XCTAssertEqual(have.sorted(), want.keys.sorted(), "an entry is missing, doubled or left behind")
        XCTAssertEqual(loose, want.count, "energy samples")
        for (id, v) in want { XCTAssertEqual(kcal[id] ?? -1, v, accuracy: 0.5) }
    }

    // MARK: Water. A sample without the app's mark stands for a bottle's.

    let water = HKQuantityType(.dietaryWater)
    func all(_ mine: Bool) async throws -> [HKQuantitySample] {
        try await withCheckedThrowingContinuation { go in
            store.execute(HKSampleQuery(sampleType: water, predicate: nil, limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, s, e in
                if let e { go.resume(throwing: e) } else { go.resume(returning: (s as? [HKQuantitySample] ?? []).filter { ($0.metadata?["ct_water_id"] != nil) == mine }) }
            })
        }
    }
    func served() async throws -> [[String: Any]] {
        let (d, _) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:4595/water")!)
        return try JSONSerialization.jsonObject(with: d) as! [[String: Any]]
    }

    func testBottle() async throws {
        try await store.save(HKQuantitySample(type: water, quantity: HKQuantity(unit: .literUnit(with: .milli), doubleValue: 500), start: Date(), end: Date()))
    }

    func testWaterOnceEach() async throws {
        let mine = try await all(true), bottle = try await all(false), rows = try await served()
        print("CHECK water: here \(mine.count), bottle \(bottle.count), server \(rows.count)")
        XCTAssertEqual(mine.count, 1)
        XCTAssertEqual(mine.first?.quantity.doubleValue(for: .fluidOunceUS()) ?? 0, 12, accuracy: 0.05)
        XCTAssertEqual(bottle.count, 1)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows.filter { $0["bottle"] as? Bool == true }.compactMap { $0["id"] as? String }, bottle.map { $0.uuid.uuidString })
        try await store.delete(bottle)
    }

    func testBottleGone() async throws {
        let rows = try await served(), mine = try await all(true)
        XCTAssertEqual(rows.count, 1, "the bottle's reading should have gone")
        XCTAssertEqual(mine.count, 1)
    }

    func testWeighIn() async throws {
        try await store.save(HKQuantitySample(type: HKQuantityType(.bodyMass), quantity: HKQuantity(unit: .pound(), doubleValue: 187.4), start: Date(), end: Date()))
    }

    @MainActor func testWidgetPictures() {
        let today = Entry.day(Date())
        let some = Summary(calories: 1240, proteinG: 96, carbsG: 130, fatG: 48, kcalTarget: 1900, proteinTarget: nil, date: today)
        var over = some, none = some, old = some
        over.calories = 2105; none.kcalTarget = nil; old.date = "2001-01-01"
        for (name, s) in [("target", some), ("over", over), ("no-target", none), ("new-day", old)] as [(String, Summary)] {
            let e = Entry(date: Date(), summary: s)
            for (mode, scheme) in [("light", ColorScheme.light), ("dark", .dark)] {
                picture("widget-\(name)-\(mode)", HomeView(entry: e).dressed(.automatic).environment(\.colorScheme, scheme).padding(14).frame(width: 338, height: 158).background(Look(dark: scheme == .dark).back))
            }
            picture("lock-\(name)", StatsView(entry: e).frame(width: 160, height: 66).foregroundColor(.white).background(Color.gray))
        }
        XCTAssertEqual(Entry(date: Date(), summary: old).eaten, 0)
        XCTAssertEqual(Entry(date: Date(), summary: old).target, 1900)
        XCTAssertNil(Entry(date: Date(), summary: none).target)
    }

    @MainActor private func picture(_ name: String, _ view: some View) {
        let r = ImageRenderer(content: view)
        r.scale = 3
        let a = XCTAttachment(image: r.uiImage!)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
