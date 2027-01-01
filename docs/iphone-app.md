# The iPhone app

The page is inside the app (Capacitor); it talks to the home server at the address it was built with (the `HOME_URL` secret).

- **Without a connection** every change is kept on the phone, shows at once as "Waiting to send", and goes up in order when the server answers. One the server refuses stays under Settings, "Not sent yet", until it is tried again or removed.
- **Apple Health** is written only from what the server holds. Each food carries its entry's number, so it is written once, and follows an edit or a deletion. Weight and activity are read.
- **Water** goes both ways (`src/lib/health/water-sync.ts`). What other apps and bottles recorded in the last 30 days is sent to the server whole, so edits and deletions follow; what was added in the app is written to Apple Health once, marked `ct_water_id`, and marked samples are never read back. This happens while the app is open, so the server knows the bottle's water as of the last time the app was opened (`read` in `GET /api/water`).
- **Widgets**: today's totals, the chat and the camera. They follow the phone's light or dark, and Edit Widget has Appearance. The colours and that setting are in `ios/App/CalorieWidget/WidgetLook.swift`, a file other apps' widgets share: change it in one and copy it to the others.

## A new version

1. Push to `main`, or run "iPhone app" on any branch. It is used on a simulated iPhone against a made-up home server, offline too, and Apple Health is compared with the server entry by entry (`ios/App/AppUITests`, `ios/App/HealthChecks`); then it is built and signed. `ios-check` only tries it.
2. `node ios/ci/publish.mjs <run id> <folder of the install page's repository>` puts it on its install page.

`ios/ci/add-tests.rb` adds the checks to the Xcode project on the build machine, so the shipped project never holds them. The signing secrets are `IOS_*`; the profiles are "CalorieTracker AdHoc" and "Calorie Tracker Widget".
