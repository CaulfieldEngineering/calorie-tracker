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

    /// samples: [{ id, date, calories?, protein?, carbs?, fat? }]
    /// Each sample becomes a food correlation grouping the present macros,
    /// tagged with the CT entry id in metadata for traceability.
    @objc func writeNutrition(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("HealthKit is not available on this device")
            return
        }
        guard let samples = call.getArray("samples") as? [[String: Any]] else {
            call.reject("samples array is required")
            return
        }

        var toSave = [HKSample]()
        for s in samples {
            let id = s["id"] as? String ?? ""
            let dateStr = s["date"] as? String
            let date = parseDate(dateStr) ?? Date()
            let metadata: [String: Any] = id.isEmpty ? [:] : ["ct_entry_id": id]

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
                let sample = HKQuantitySample(type: type, quantity: qty, start: date, end: date, metadata: metadata)
                grouped.insert(sample)
            }
            if grouped.isEmpty { continue }
            if let foodType = HKObjectType.correlationType(forIdentifier: .food) {
                let correlation = HKCorrelation(type: foodType, start: date, end: date, objects: grouped, metadata: metadata)
                toSave.append(correlation)
            } else {
                toSave.append(contentsOf: grouped)
            }
        }

        if toSave.isEmpty {
            call.resolve(["written": 0])
            return
        }
        store.save(toSave) { success, error in
            if let error = error {
                call.reject("Write failed: \(error.localizedDescription)")
                return
            }
            call.resolve(["written": success ? samples.count : 0])
        }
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
