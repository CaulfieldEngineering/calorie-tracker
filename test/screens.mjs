// Opens every screen at phone size in WebKit, does what a person does, and keeps a picture of each.
//   PLAYWRIGHT=<folder of a playwright package> node test/screens.mjs <folder for the pictures>
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { scratch, seed } from './scratch.mjs'
const { webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright')
const out = process.argv[2] ?? 'data/shots'
mkdirSync(out, { recursive: true })
let s
const browser = await webkit.launch()
let bad = 0
const ok = (name, v, note = '') => { if (!v) bad++; console.log(v ? 'ok  ' : 'FAIL', name, v ? '' : note) }
try {
  for (const [theme, width, height] of [['light', 390, 844], ['dark', 390, 844], ['light', 375, 667]]) {
    s = await scratch()
    await seed(s.api)
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, timezoneId: 'America/New_York' })
    const page = await ctx.newPage()
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', (e) => { if (!/access control checks/.test(e.message)) errors.push(e.message) }) // a request cut off by a reload is none
    page.on('dialog', (d) => void d.accept())
    await page.goto(`${s.base}/?energyDemo=1`)
    if (theme === 'dark') { await page.evaluate(() => localStorage.setItem('calorie-tracker.settings.v2', '{"dark":true}')); await page.reload() }
    await page.evaluate(() => { const st = document.createElement('style'); st.textContent = innerHeight > 700 ? '.bar{padding-top:47px!important}.tabs{padding-bottom:34px!important}' : ''; document.head.append(st) })
    let n = 0
    const shot = async (name) => {
      await page.waitForTimeout(350)
      const wide = await page.evaluate(() => [...document.querySelectorAll('.scroll')].filter((e) => e.scrollWidth > e.clientWidth + 1).length)
      ok(`${theme} ${width} ${name}: nothing wider than the screen`, !wide)
      await page.screenshot({ path: `${out}/${theme}-${width}-${String(++n).padStart(2, '0')}-${name}.png` })
    }
    // The tabs stay in the page while another is open, so only what can be seen counts.
    const seen = { visible: true }, T = (...a) => page.getByText(...a).filter(seen), L = (...a) => page.getByLabel(...a).filter(seen), B = (...a) => page.getByRole(...a).filter(seen), I = (...a) => page.getByTestId(...a), R = (...a) => page.locator(...a).filter(seen)
    const tab = (t) => page.locator('.tabs button', { hasText: t }).click()
    const bar = (t) => page.locator('.bar button:visible', { hasText: t }).last().click()
    const total = async () => Number((await I('day-total').innerText()).replace(',', ''))
    const sent = () => page.waitForFunction(() => indexedDB.open('calories', 1) && true).then(() => page.waitForTimeout(500))
    await L('Message').waitFor()
    await shot('chat')
    await L('Message').fill('protein shake')
    await shot('chat-typing')
    await L('Send').click()
    await page.locator('.msg', { hasText: 'Logged' }).last().waitFor()
    await shot('chat-logged')
    await tab('Diary')
    await T('Protein Shake').first().waitFor()
    const t0 = await total()
    await shot('diary')
    await page.locator('.scroll:visible').last().evaluate((e) => e.scrollTo(0, 99999))
    await shot('diary-end')
    await R('button.row', { hasText: 'Turkey and Swiss' }).first().click()
    await shot('entry')
    await bar('Edit')
    await shot('entry-edit')
    await L('Calories', { exact: true }).last().fill('500')
    await bar('Save')
    await page.locator('.screen .row', { hasText: '500' }).last().waitFor()
    await L('Back').last().click()
    await sent()
    ok('an edit changes the day', (await total()) === t0 + 70, `${await total()} from ${t0}`)
    await R('button.row', { hasText: 'Apple' }).first().click()
    await B('button', { name: 'Delete' }).last().click()
    await sent()
    ok('a delete changes the day', (await total()) === t0 + 70 - 95, String(await total()))
    await L('Add to Snack').click()
    await L('Name', { exact: true }).fill('Test Cracker')
    await L('Calories', { exact: true }).last().fill('95')
    await shot('entry-new')
    await bar('Add')
    await R('button.row', { hasText: 'Test Cracker' }).first().waitFor()
    ok('a new entry changes the day', (await total()) === t0 + 70, String(await total()))
    await L('Water', { exact: true }).click(); await B('button', { name: '16 oz' }).click(); await L('Other amount').fill('20'); await B('button', { name: 'Add', exact: true }).click()
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=water-total]')].at(-1)?.textContent === '36'); await sent()
    await shot('water')
    ok('water is kept, once each', (await s.api('GET', '/api/water')).list.reduce((a, w) => a + w.oz, 0) === 36)
    await L('Back').last().click(); await I('water-total').scrollIntoViewIfNeeded(); await shot('diary-water')
    await L('Days').click(); await T('Each day').waitFor(); await shot('days')
    await L('Back').last().click()
    await tab('Meals'); await T('Saved', { exact: true }).waitFor(); await shot('meals')
    await R('button.row', { hasText: 'Protein Shake' }).first().click()
    await L('Amount').fill('2'); await shot('meal')
    await B('button', { name: 'Log', exact: true }).click()
    await R('button.row', { hasText: 'Protein Shake × 2' }).first().waitFor()
    ok('a saved meal is logged', (await total()) === t0 + 70 + 480, String(await total()))
    await tab('Meals'); await L('New meal').click(); await shot('meal-new'); await bar('Cancel')
    await tab('Settings'); await T('1900').waitFor(); await shot('settings')
    await R('button.row', { hasText: 'Calories a day' }).click(); await shot('target'); await bar('Cancel')
    await R('button.row', { hasText: 'Profile' }).click(); await shot('profile'); await R('button.row', { hasText: 'Sex' }).click(); await shot('choice'); await L('Back').last().click(); await L('Back').last().click()
    await R('button.row', { hasText: 'Weight' }).click(); await T('Readings').waitFor(); await shot('weight'); await L('Back').last().click()
    // Without a connection: it is kept, it shows, it survives closing the app, and it arrives once.
    const day = async () => (await s.api('GET', `/api/entries?from=2000-01-01&to=2100-01-01&offsetMinutes=-300`)).list.filter((e) => e.Title.toLowerCase() === 'night soup').length
    const had = await day()
    await ctx.route('**/api/**', (r) => r.abort())
    await tab('Chat'); await L('Message').fill('night soup 210 cal'); await L('Send').click()
    await T('Waiting to send').waitFor(); await shot('offline-chat')
    await tab('Diary'); await L('Add to Dinner').click(); await L('Name', { exact: true }).fill('Night Soup'); await L('Calories', { exact: true }).last().fill('210'); await bar('Add')
    await T('Waiting to send', { exact: false }).last().waitFor(); await shot('offline-diary')
    await tab('Settings'); await R('button.row', { hasText: 'Changes' }).click(); await shot('not-sent')
    ok('offline: nothing has arrived', (await day()) === had)
    const pg2 = await ctx.newPage(); await page.close()
    await ctx.unroute('**/api/**')
    await pg2.goto(s.base)
    for (let i = 0; i < 30 && (await day()) < had + 2; i++) await pg2.waitForTimeout(200)
    await pg2.waitForTimeout(800)
    ok('back online: both arrived, once each', (await day()) === had + 2, String(await day()))
    ok('no errors on the page', !errors.length, errors.join(' | '))
    await ctx.close()
    await s.stop()
  }
} catch (e) { bad++; await browser.contexts().at(-1)?.pages().at(-1)?.screenshot({ path: `${out}/failed.png` }).catch(() => {}); console.log('FAIL', e.message.split('\n').slice(0, 6).join('\n')) } finally { await browser.close(); s?.child.kill() }
console.log(bad ? `${bad} failed` : 'all passed')
process.exit(bad ? 1 : 0)
