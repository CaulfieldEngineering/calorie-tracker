// Puts a built app on its install page:  node ios/ci/publish.mjs <run id> <folder of the install page's repository>
// The page stays in step with what the phone is asked to install: app, manifest, icon and version are written together.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [run, pages] = process.argv.slice(2)
if (!run || !pages) throw new Error('node ios/ci/publish.mjs <run id> <pages folder>')
const here = path.resolve(import.meta.dirname, '..'), URL_ = 'https://caulfieldengineering.github.io/blocks-install/calories', ID = 'com.caulfieldengineering.calorietracker', NAME = 'Calorie Tracker'
const git = (...a) => execFileSync('git', ['-C', pages, ...a], { encoding: 'utf8' })
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'calories-'))
execFileSync('gh', ['run', 'download', run, '-R', 'CaulfieldEngineering/calorie-tracker', '-n', 'app', '-D', tmp], { stdio: 'inherit' })
const version = fs.readFileSync(path.join(tmp, 'version.txt'), 'utf8').trim()
if (git('status', '--porcelain')) throw new Error('the pages folder has changes of its own')
git('pull', '--ff-only', '-q')
const out = path.join(pages, 'calories')
fs.mkdirSync(out, { recursive: true })
fs.copyFileSync(path.join(tmp, 'app.ipa'), path.join(out, 'app.ipa'))
fs.copyFileSync(path.join(here, 'App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'), path.join(out, 'icon.png'))
fs.writeFileSync(path.join(out, 'version.json'), `{"version": "${version}", "builtAt": "${new Date().toISOString()}"}\n`)
fs.writeFileSync(path.join(out, 'manifest.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
  <key>assets</key><array>
    <dict><key>kind</key><string>software-package</string><key>url</key><string>${URL_}/app.ipa</string></dict>
    <dict><key>kind</key><string>full-size-image</string><key>url</key><string>${URL_}/icon.png</string></dict>
  </array>
  <key>metadata</key><dict>
    <key>bundle-identifier</key><string>${ID}</string>
    <key>bundle-version</key><string>${version}</string>
    <key>kind</key><string>software</string>
    <key>title</key><string>${NAME}</string>
  </dict>
</dict></array></dict></plist>
`)
fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Install ${NAME}</title>
  <style>
    body { margin: 0; min-height: 100dvh; display: grid; place-items: center; background: #f1ebdd; color: #1a1a1a; font: 16px/1.5 -apple-system, sans-serif; text-align: center; -webkit-text-size-adjust: 100%; }
    img { width: 84px; border-radius: 19px; }
    h1 { margin: 12px 0 2px; font-size: 22px; font-weight: 600; }
    p { margin: 0; color: #5c564b; font-size: 14px; }
    a { display: block; margin: 24px 0 16px; padding: 13px 56px; border-radius: 10px; background: #6fb7a0; color: #10201b; font-size: 17px; font-weight: 600; text-decoration: none; }
  </style>
</head>
<body><main>
  <img src="icon.png" alt="" />
  <h1>${NAME}</h1>
  <p>Version ${version}</p>
  <a href="itms-services://?action=download-manifest&amp;url=${URL_}/manifest.plist">Install</a>
  <p>Open in our Browser on the iPhone</p>
</main></body>
</html>
`)
git('add', 'calories')
git('commit', '-q', '-m', `${NAME} ${version}`)
git('push', '-q')
fs.rmSync(tmp, { recursive: true })
console.log(`${NAME} ${version} at ${URL_}/`)
