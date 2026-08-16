# Apple Health scope versioning

## The problem this solves

HealthKit's `requestAuthorization` is the **only** call that registers a data
type with iOS. It runs once — when the user taps **Connect Apple Health**. After
that the app considers itself "connected" (`health.connected.v1` in
localStorage) and never shows the Connect button again.

So when we **add a new HealthKit scope** (a new read or write type), every
already-connected user is stranded: their app was authorized for the *old* set,
`requestAuthorization` is never called again, and iOS never even lists the new
type under Settings → Health → Data Access.

This bit us concretely: `workoutType` read was added for the Diary Activity
itemization, but existing users (who connected before it existed) saw their
Apple Watch runs stay lumped into "ambient" — because their device was never
asked for workout-read. The in-place app update preserved the stale
"connected" flag, hiding the only re-request path.

## The mechanism

A single integer, **`SCOPE_VERSION`** (`src/lib/health/index.ts`), tracks the
requested scope set. Each user stores the version they last authorized in
`health.authScopeVersion` (`getAckedScopeVersion` / `setAckedScopeVersion` in
`connection.ts`).

On `HealthPanel` mount, for a user who is **native + HealthKit-available +
connected**, `runScopeMigration` compares the two. If the stored version trails
`SCOPE_VERSION`, it calls `requestAuthorization` **once** and persists the new
version. Because HealthKit only presents a sheet for types that are still
*undetermined*:

- A user already granted everything → **no sheet, no interruption**.
- A user missing a newly-added scope → **exactly one prompt** for just that type.

A fresh Connect and the manual **"Refresh Apple Health permissions"** row (in
the connected panel) both also stamp `authScopeVersion = SCOPE_VERSION`. The
manual row is the self-serve hatch if the auto-heal ever doesn't fire.

Legacy users who authorized before versioning existed default to `0`, so their
first post-deploy mount always trails and heals.

## How to add a new scope (the whole checklist)

1. Add the metric to `READ_METRICS` or `WRITE_METRICS` in
   `src/lib/health/index.ts` (and map it in `HealthPlugin.swift` /
   `requestAuthorization` if it's a new type there). If the app needs to
   **query** the type — not just write it — make sure it is in the *read*
   array too: write permission alone does not make samples visible to a
   query, which is why v3 added read on the four dietary types.
2. **Bump `SCOPE_VERSION`** by one, and add a `// vN — <what changed>` line to
   its doc comment.
3. That's it. On their next cold start, every connected user is re-prompted
   once for the new scope; nobody re-approves what they already granted.

Version history lives in the `SCOPE_VERSION` doc comment: v1 weight + energy
read and nutrition write, v2 added workout read, v3 added dietary **read** so
the nutrition sync can reconcile what it previously wrote.

> This is a **web-layer** change — it ships through the normal Vercel deploy.
> The native `requestAuthorization` bridge already exists, so **no new native
> build / sideload is required** to heal existing users.

## Notes / limits

- HealthKit never reports read-grant status back to the app (privacy), so we
  can't *verify* the user enabled the new toggle — we can only ensure the sheet
  is presented. If a user declines, the manual "Refresh" row lets them retry,
  and iOS Settings → Health → Data Access is the ultimate source of truth.
- Removing a scope doesn't need a bump (nothing to re-request); just drop it
  from the metric set.
