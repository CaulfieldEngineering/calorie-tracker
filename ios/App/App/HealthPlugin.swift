import Foundation
import Capacitor
import HealthKit

/// Custom HealthKit bridge for Calorie Tracker.
///
/// Scoped to exactly the metrics the app uses (see
/// docs/APPLE_HEALTH_INTEGRATION.md):
///   write — dietary energy, protein, carbs, fat (total)
///   read  — body mass (weight), active energy, basal energy
///
/// Replaces the `capacitor-health` community plugin, which is read-only and
/// supports none of the nutrition write / weight / basal-energy read we need.
/// Like the other custom plugins in this target (WidgetBridgePlugin,
/// PhotoLibraryPlugin) it is compiled into the App target and auto-registered
/// by Capacitor via CAPBridgedPlugin. The JS side lives in src/lib/health/.
///
/// The Capacitor bridge is injected into the remotely-loaded Vercel page
/// (server.url mode), so these methods are callable from the live web app when
/// it runs inside the native shell. On a real browser the plugin is absent and
/// the JS wrapper no-ops.
@objc(HealthPlugin)
public class HealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HealthPlugin"
    public let jsName = "Health"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAuthStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeNutrition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reconcileNutrition", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readWater", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reconcileWater", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readWeight", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readEnergy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readWorkouts", returnType: CAPPluginReturnPromise),
    ]

    private let store = HKHealthStore()

    // MARK: - Date helpers

    /// Parse a JS ISO string, tolerating both with- and without-fractional
    /// seconds (Date.toISOString() emits ".000Z"; some callers don't).
    private func parseDate(_ s: String?) -> Date? {
        guard let s = s else { return nil }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: s) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: s)
    }

    private func isoString(_ d: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: d)
    }

    // MARK: - Type mapping

    private func quantityType(_ key: String) -> HKQuantityType? {
        let id: HKQuantityTypeIdentifier
        switch key {
        case "dietaryEnergy": id = .dietaryEnergyConsumed
        case "protein":       id = .dietaryProtein
        case "carbs":         id = .dietaryCarbohydrates
        case "fat":           id = .dietaryFatTotal
        case "water":         id = .dietaryWater
        case "weight":        id = .bodyMass
        case "activeEnergy":  id = .activeEnergyBurned
        case "basalEnergy":   id = .basalEnergyBurned
        default: return nil
        }
        return HKQuantityType.quantityType(forIdentifier: id)
    }

    // MARK: - Availability

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": HKHealthStore.isHealthDataAvailable()])
    }

    // MARK: - Authorization

    @objc func requestAuthorization(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        let readKeys = call.getArray("read", String.self) ?? []
        let writeKeys = call.getArray("write", String.self) ?? []

        var readTypes = Set<HKObjectType>()
        for k in readKeys { if let t = quantityType(k) { readTypes.insert(t) } }
        // Workouts are always requested (Diary Activity section).
        readTypes.insert(HKObjectType.workoutType())
        var writeTypes = Set<HKSampleType>()
        for k in writeKeys { if let t = quantityType(k) { writeTypes.insert(t) } }

        store.requestAuthorization(toShare: writeTypes, read: readTypes) { success, error in
            if let error = error {
                call.reject("Authorization failed: \(error.localizedDescription)")
                return
            }
            // iOS never reveals read-grant status and only resolves the sheet;
            // the JS layer treats success=true as "the user has been asked".
            call.resolve(["granted": success])
        }
    }

    /// Per-type *write* authorization status. iOS does not expose read status
    /// for privacy, so the JS layer only relies on this for the write metrics.
    @objc func getAuthStatus(_ call: CAPPluginCall) {
        let writeKeys = call.getArray("write", String.self) ?? []
        var result = [String: String]()
        for k in writeKeys {
            guard let t = quantityType(k) else { continue }
            switch store.authorizationStatus(for: t) {
            case .sharingAuthorized:    result[k] = "granted"
            case .sharingDenied:        result[k] = "denied"
            case .notDetermined:        result[k] = "notDetermined"
            @unknown default:           result[k] = "notDetermined"
            }
        }
        call.resolve(["write": result])
    }

    // MARK: - Read workouts

    /// Discrete HKWorkout samples in range, each with its recorded active energy
    /// and a readable activity name. Feeds the Diary Activity section. Uses the
    /// workout's own totalEnergyBurned (available iOS 15+; deprecated in 18 but
    /// functional) — accurate enough for the itemization; a per-workout
    /// ActiveEnergyBurned statistics query is a later refinement.
    @objc func readWorkouts(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        let start = parseDate(call.getString("start"))
        let end = parseDate(call.getString("end")) ?? Date()
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)

        let query = HKSampleQuery(sampleType: .workoutType(), predicate: predicate, limit: HKObjectQueryNoLimit, sortDescriptors: [sort]) { _, results, error in
            if let error = error {
                call.reject("Workout query failed: \(error.localizedDescription)")
                return
            }
            let kcal = HKUnit.kilocalorie()
            let out: [[String: Any]] = (results as? [HKWorkout] ?? []).map { w in
                let active = w.totalEnergyBurned?.doubleValue(for: kcal) ?? 0
                return [
                    "id": w.uuid.uuidString,
                    "startAt": self.isoString(w.startDate),
                    "endAt": self.isoString(w.endDate),
                    "activityName": Self.activityName(w.workoutActivityType),
                    "durationMin": (w.duration / 60.0 * 10).rounded() / 10,
                    "activeKcal": active.rounded(),
                    "sourceApp": w.sourceRevision.source.name,
                ]
            }
            call.resolve(["workouts": out])
        }
        store.execute(query)
    }

    /// Readable name for the common HKWorkoutActivityType values.
    private static func activityName(_ t: HKWorkoutActivityType) -> String {
        switch t {
        case .running: return "Running"
        case .walking: return "Walking"
        case .cycling: return "Cycling"
        case .hiking: return "Hiking"
        case .swimming: return "Swimming"
        case .yoga: return "Yoga"
        case .functionalStrengthTraining: return "Functional Strength Training"
        case .traditionalStrengthTraining: return "Traditional Strength Training"
        case .highIntensityIntervalTraining: return "HIIT"
        case .coreTraining: return "Core Training"
        case .elliptical: return "Elliptical"
        case .rowing: return "Rowing"
        case .stairClimbing: return "Stair Climbing"
        case .pilates: return "Pilates"
        case .dance: return "Dance"
        default: return "Workout"
        }
    }

    // MARK: - Write nutrition

    /// Metadata key carrying the Calorie Tracker entry id. This is the join key
    /// between a CT `FoodEntries` row and the HealthKit objects we wrote for it.
    private static let kEntryId = "ct_entry_id"
    /// Metadata key carrying a content fingerprint of the entry (see
    /// src/lib/health/nutrition-sync.ts `entryContentHash`). Same id + same hash
    /// means the sample already in HealthKit is up to date and can be left
    /// alone; a differing (or absent) hash means it is stale and gets rewritten.
    private static let kHash = "ct_hash"

    /// The four dietary types we write. Used both for saving and for the
    /// orphan sweep during reconcile.
    private func nutritionQuantityTypes() -> [HKQuantityType] {
        let ids: [HKQuantityTypeIdentifier] = [
            .dietaryEnergyConsumed, .dietaryProtein, .dietaryCarbohydrates, .dietaryFatTotal,
        ]
        return ids.compactMap { HKQuantityType.quantityType(forIdentifier: $0) }
    }

    /// Turn one JS sample dict into the HealthKit objects representing it:
    /// a food correlation grouping the present macros (preferred — that is what
    /// makes it show up as a single "food" in the Health app), or the loose
    /// quantity samples if the correlation type is somehow unavailable.
    /// Every object carries the entry id + content hash in metadata.
    /// Returns [] when the entry has no positive macro worth writing.
    private func makeObjects(_ s: [String: Any]) -> [HKObject] {
        let id = s["id"] as? String ?? ""
        let date = parseDate(s["date"] as? String) ?? Date()
        var metadata = [String: Any]()
        if !id.isEmpty { metadata[Self.kEntryId] = id }
        if let h = s["hash"] as? String, !h.isEmpty { metadata[Self.kHash] = h }

        var grouped = Set<HKSample>()
        let macroMap: [(String, HKUnit, HKQuantityTypeIdentifier)] = [
            ("calories", .kilocalorie(), .dietaryEnergyConsumed),
            ("protein",  .gram(),        .dietaryProtein),
            ("carbs",    .gram(),        .dietaryCarbohydrates),
            ("fat",      .gram(),        .dietaryFatTotal),
        ]
        for (field, unit, typeId) in macroMap {
            guard let raw = s[field] as? NSNumber,
                  let type = HKQuantityType.quantityType(forIdentifier: typeId) else { continue }
            let value = raw.doubleValue
            if value <= 0 { continue }
            let qty = HKQuantity(unit: unit, doubleValue: value)
            grouped.insert(HKQuantitySample(type: type, quantity: qty, start: date, end: date, metadata: metadata))
        }
        if grouped.isEmpty { return [] }
        if let foodType = HKObjectType.correlationType(forIdentifier: .food) {
            return [HKCorrelation(type: foodType, start: date, end: date, objects: grouped, metadata: metadata)]
        }
        return Array(grouped)
    }

    /// samples: [{ id, date, calories?, protein?, carbs?, fat?, hash? }]
    ///
    /// Blind append — kept for callers that genuinely want "add these, don't
    /// look at what's there". The sync engine uses `reconcileNutrition`
    /// instead, which is idempotent; this one will happily write a duplicate
    /// if called twice with the same samples.
    @objc func writeNutrition(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        guard let samples = call.getArray("samples") as? [[String: Any]] else {
            call.reject("samples array is required")
            return
        }

        var toSave = [HKObject]()
        var writtenEntries = 0
        for s in samples {
            let objs = makeObjects(s)
            if objs.isEmpty { continue }
            toSave.append(contentsOf: objs)
            writtenEntries += 1
        }

        if toSave.isEmpty {
            call.resolve(["written": 0])
            return
        }
        // Report the number of entries actually persisted, not the number
        // offered — samples with no positive macro are skipped above.
        store.save(toSave) { success, error in
            if let error = error {
                call.reject("Write failed: \(error.localizedDescription)")
                return
            }
            call.resolve(["written": success ? writtenEntries : 0])
        }
    }

    // MARK: - Reconcile nutrition (the sync engine's main entry point)

    /// Make a date range in HealthKit exactly match the entries the app holds
    /// for it. This is the operation the JS sync engine calls whenever a day's
    /// entries change; `writeNutrition`'s append-only semantics cannot express
    /// an edit or a deletion.
    ///
    /// params: { start: ISO, end: ISO, samples: [{ id, date, hash, macros… }] }
    ///
    /// Algorithm, scoped throughout to **objects this app authored** (HealthKit
    /// forbids deleting another source's samples, and we must never touch data
    /// the user logged in another nutrition app):
    ///
    ///   1. Query our food correlations in range. Keep the ones whose
    ///      `ct_entry_id` is still wanted AND whose `ct_hash` matches — those
    ///      are untouched, which keeps HealthKit churn (and sample UUIDs)
    ///      stable for meals that did not change.
    ///   2. Delete the rest: entries deleted in CT, entries whose macros were
    ///      edited, samples written before hashing existed, and — because the
    ///      keep-set admits each id only once — any duplicate rows left behind
    ///      by the old append-only sync.
    ///   3. Sweep loose quantity samples in range that are not accounted for by
    ///      a kept correlation (children orphaned by step 2, or legacy
    ///      uncorrelated writes).
    ///   4. Write the entries that are new or changed.
    ///
    /// Resolves { written, deleted, unchanged } — entry counts, not object
    /// counts, so the numbers mean something to a human reading the UI.
    ///
    /// NOTE: an empty `samples` for a non-empty range is a legitimate
    /// instruction to clear that range. The JS side must therefore only call
    /// this with entries it actually fetched successfully — never with [] as a
    /// fallback after a failed fetch.
    @objc func reconcileNutrition(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        guard let start = parseDate(call.getString("start")),
              let end = parseDate(call.getString("end")) else {
            call.reject("start and end are required")
            return
        }
        guard let foodType = HKObjectType.correlationType(forIdentifier: .food) else {
            call.reject("food correlation type unavailable")
            return
        }
        let incoming = (call.getArray("samples") as? [[String: Any]]) ?? []
        var desired = [String: [String: Any]]()
        for s in incoming {
            guard let id = s["id"] as? String, !id.isEmpty else { continue }
            desired[id] = s
        }

        let inRange = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let authoredByUs = HKQuery.predicateForObjects(from: [HKSource.default()])
        let scope = NSCompoundPredicate(andPredicateWithSubpredicates: [inRange, authoredByUs])

        let query = HKSampleQuery(sampleType: foodType, predicate: scope,
                                  limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, results, error in
            if let error = error {
                call.reject("Reconcile query failed: \(error.localizedDescription)")
                return
            }
            var keep = Set<String>()
            var doomed = [HKObject]()
            for correlation in (results ?? []) {
                let id = correlation.metadata?[Self.kEntryId] as? String
                let hash = correlation.metadata?[Self.kHash] as? String
                if let id = id, let hash = hash, !keep.contains(id),
                   let want = desired[id], (want["hash"] as? String) == hash {
                    keep.insert(id)
                } else {
                    doomed.append(correlation)
                }
            }

            self.deleteObjects(doomed) { deleteError in
                if let deleteError = deleteError {
                    call.reject("Reconcile delete failed: \(deleteError.localizedDescription)")
                    return
                }
                self.sweepOrphanQuantities(scope: scope, keep: keep) { sweptCount, sweepError in
                    if let sweepError = sweepError {
                        call.reject("Reconcile sweep failed: \(sweepError.localizedDescription)")
                        return
                    }
                    var toSave = [HKObject]()
                    var writtenEntries = 0
                    for (id, sample) in desired where !keep.contains(id) {
                        let objs = self.makeObjects(sample)
                        if objs.isEmpty { continue }
                        toSave.append(contentsOf: objs)
                        writtenEntries += 1
                    }
                    let deletedTotal = doomed.count + sweptCount
                    guard !toSave.isEmpty else {
                        call.resolve(["written": 0, "deleted": deletedTotal, "unchanged": keep.count])
                        return
                    }
                    self.store.save(toSave) { success, saveError in
                        if let saveError = saveError {
                            call.reject("Reconcile write failed: \(saveError.localizedDescription)")
                            return
                        }
                        call.resolve([
                            "written": success ? writtenEntries : 0,
                            "deleted": deletedTotal,
                            "unchanged": keep.count,
                        ])
                    }
                }
            }
        }
        store.execute(query)
    }

    /// `store.delete` errors on an empty array, so guard it.
    private func deleteObjects(_ objects: [HKObject], _ done: @escaping (Error?) -> Void) {
        guard !objects.isEmpty else {
            done(nil)
            return
        }
        store.delete(objects) { _, error in done(error) }
    }

    /// Delete our own dietary quantity samples in range that no kept
    /// correlation accounts for. Runs *after* the correlation delete, so it
    /// also mops up children if this iOS version leaves them behind when their
    /// parent correlation is removed.
    private func sweepOrphanQuantities(scope: NSPredicate, keep: Set<String>,
                                       _ done: @escaping (Int, Error?) -> Void) {
        let types = nutritionQuantityTypes()
        guard !types.isEmpty else {
            done(0, nil)
            return
        }
        let lock = NSLock()
        var remaining = types.count
        var doomed = [HKObject]()
        var firstError: Error?

        for type in types {
            let q = HKSampleQuery(sampleType: type, predicate: scope,
                                  limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, results, error in
                lock.lock()
                if let error = error, firstError == nil { firstError = error }
                for sample in (results ?? []) {
                    guard let id = sample.metadata?[Self.kEntryId] as? String, keep.contains(id) else {
                        doomed.append(sample)
                        continue
                    }
                }
                remaining -= 1
                let finished = remaining == 0
                let err = firstError
                let batch = doomed
                lock.unlock()

                guard finished else { return }
                if let err = err {
                    done(0, err)
                    return
                }
                self.deleteObjects(batch) { deleteError in done(batch.count, deleteError) }
            }
            store.execute(q)
        }
    }

    // MARK: - Water

    /// Marks a water sample this app wrote, with the Id of its row. Marked samples are never read back as readings.
    private static let kWaterId = "ct_water_id"
    private static let kWaterHash = "ct_water_hash"

    /// { start, end } -> { samples: [{ uuid, date, ml, source }] }: all water in the span except what this app wrote.
    @objc func readWater(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable(), let type = HKQuantityType.quantityType(forIdentifier: .dietaryWater),
              let start = parseDate(call.getString("start")), let end = parseDate(call.getString("end")) else {
            call.reject("start and end are required, on a device with Apple Health")
            return
        }
        let span = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        store.execute(HKSampleQuery(sampleType: type, predicate: span, limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, results, error in
            guard let results = results as? [HKQuantitySample], error == nil else {
                call.reject("Water query failed: \(error?.localizedDescription ?? "no answer")")
                return
            }
            let ml = HKUnit.literUnit(with: .milli)
            call.resolve(["samples": results.filter { $0.metadata?[Self.kWaterId] == nil }.map { s -> [String: Any] in
                ["uuid": s.uuid.uuidString, "date": self.isoString(s.startDate), "ml": s.quantity.doubleValue(for: ml), "source": s.sourceRevision.source.name]
            }])
        })
    }

    /// { start, end, samples: [{ id, date, ml }] }: makes the water this app wrote in the span match, each row once.
    @objc func reconcileWater(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable(), let type = HKQuantityType.quantityType(forIdentifier: .dietaryWater),
              let start = parseDate(call.getString("start")), let end = parseDate(call.getString("end")),
              let incoming = call.getArray("samples") as? [[String: Any]] else {
            call.reject("start, end and samples are required, on a device with Apple Health")
            return
        }
        var want = [String: HKQuantitySample]()
        for s in incoming {
            guard let id = s["id"] as? String, let text = s["date"] as? String, let date = parseDate(text), let ml = (s["ml"] as? NSNumber)?.doubleValue, ml > 0 else { continue }
            want[id] = HKQuantitySample(type: type, quantity: HKQuantity(unit: .literUnit(with: .milli), doubleValue: ml), start: date, end: date,
                                        metadata: [Self.kWaterId: id, Self.kWaterHash: "\(text) \(ml)"])
        }
        let scope = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: start, end: end, options: []),
            HKQuery.predicateForObjects(from: [HKSource.default()]),
            HKQuery.predicateForObjects(withMetadataKey: Self.kWaterId),
        ])
        store.execute(HKSampleQuery(sampleType: type, predicate: scope, limit: HKObjectQueryNoLimit, sortDescriptors: nil) { _, results, error in
            guard let results = results, error == nil else {
                call.reject("Water query failed: \(error?.localizedDescription ?? "no answer")")
                return
            }
            var unchanged = 0
            var doomed = [HKObject]()
            for s in results {
                if let id = s.metadata?[Self.kWaterId] as? String, let w = want[id], w.metadata?[Self.kWaterHash] as? String == s.metadata?[Self.kWaterHash] as? String {
                    want[id] = nil // it is there already; a second one with this id goes
                    unchanged += 1
                } else { doomed.append(s) }
            }
            let fresh = Array(want.values)
            self.deleteObjects(doomed) { error in
                if let error = error { call.reject("Water delete failed: \(error.localizedDescription)"); return }
                guard !fresh.isEmpty else { call.resolve(["written": 0, "deleted": doomed.count, "unchanged": unchanged]); return }
                self.store.save(fresh) { _, error in
                    if let error = error { call.reject("Water write failed: \(error.localizedDescription)"); return }
                    call.resolve(["written": fresh.count, "deleted": doomed.count, "unchanged": unchanged])
                }
            }
        })
    }

    // MARK: - Read weight

    @objc func readWeight(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        guard let type = HKQuantityType.quantityType(forIdentifier: .bodyMass) else {
            call.reject("bodyMass type unavailable")
            return
        }
        let start = parseDate(call.getString("start"))
        let end = parseDate(call.getString("end")) ?? Date()
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)

        let query = HKSampleQuery(sampleType: type, predicate: predicate, limit: HKObjectQueryNoLimit, sortDescriptors: [sort]) { _, results, error in
            if let error = error {
                call.reject("Weight query failed: \(error.localizedDescription)")
                return
            }
            let kg = HKUnit.gramUnit(with: .kilo)
            let out: [[String: Any]] = (results as? [HKQuantitySample] ?? []).map { sample in
                [
                    "uuid": sample.uuid.uuidString,
                    "date": self.isoString(sample.startDate),
                    "kg": sample.quantity.doubleValue(for: kg),
                    "source": sample.sourceRevision.source.name,
                ]
            }
            call.resolve(["samples": out])
        }
        store.execute(query)
    }

    // MARK: - Read energy (day-bucketed active + basal)

    @objc func readEnergy(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        let cal = Calendar.current
        let end = parseDate(call.getString("end")) ?? Date()
        let start = parseDate(call.getString("start")) ?? cal.date(byAdding: .day, value: -7, to: end) ?? end
        let anchor = cal.startOfDay(for: start)
        let interval = DateComponents(day: 1)

        func bucket(_ typeId: HKQuantityTypeIdentifier, _ done: @escaping ([[String: Any]]) -> Void) {
            guard let type = HKQuantityType.quantityType(forIdentifier: typeId) else { done([]); return }
            let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
            let q = HKStatisticsCollectionQuery(quantityType: type, quantitySamplePredicate: predicate,
                                                options: .cumulativeSum, anchorDate: anchor, intervalComponents: interval)
            q.initialResultsHandler = { _, collection, error in
                if error != nil || collection == nil { done([]); return }
                var rows = [[String: Any]]()
                let dayFmt = DateFormatter()
                dayFmt.calendar = cal
                dayFmt.locale = Locale(identifier: "en_US_POSIX")
                dayFmt.dateFormat = "yyyy-MM-dd"
                collection!.enumerateStatistics(from: anchor, to: end) { stat, _ in
                    let kcal = stat.sumQuantity()?.doubleValue(for: .kilocalorie()) ?? 0
                    rows.append(["day": dayFmt.string(from: stat.startDate), "kcal": kcal])
                }
                done(rows)
            }
            store.execute(q)
        }

        // Active first, then basal, then resolve with both (avoids a race).
        bucket(.activeEnergyBurned) { active in
            bucket(.basalEnergyBurned) { basal in
                call.resolve(["active": active, "basal": basal])
            }
        }
    }
}
