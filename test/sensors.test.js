'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { AttitudeFilter, mounting, leveling, apply } = require('../lib/attitude')
const { CompassCalibration } = require('../lib/calibration')
const { GpsCorrection, variation } = require('../lib/gps-correction')
const { parseCalibration, compensate, heaterResistance, gasResistance } = require('../lib/bme680')
const { AirQuality } = require('../lib/air-quality')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { I2cBus } = require('../lib/i2c')
const { FakeBus } = require('./support/fake-bus')
const createPlugin = require('..')

const DEG = Math.PI / 180
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} != ${b}`)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Earth vector (north, east, down) seen from a boat with this attitude (standard aerospace angles).
function toBody([n, e, d], roll, pitch, yaw) {
  const [sr, cr, sp, cp, sy, cy] = [roll, pitch, yaw].flatMap((a) => [Math.sin(a), Math.cos(a)])
  return [
    cp * cy * n + cp * sy * e - sp * d,
    (sr * sp * cy - cr * sy) * n + (sr * sp * sy + cr * cy) * e + sr * cp * d,
    (cr * sp * cy + sr * sy) * n + (cr * sp * sy - sr * cy) * e + cr * cp * d
  ]
}
const accAt = (r, p, y) => toBody([0, 0, -1], r, p, y)
const magAt = (r, p, y) => toBody([20, 0, 45], r, p, y)

test('static attitude and heading, despite gyro offset', () => {
  for (const [r, p, y] of [[0, 0, 0], [20, 0, 90], [-25, 5, 200], [10, -8, 359]]) {
    const f = new AttitudeFilter()
    const a = [r * DEG, p * DEG, y * DEG]
    for (let i = 0; i < 25 * 120; i++) f.update({ acc: accAt(...a), gyro: [0.03, -0.02, 0.05], mag: magAt(...a) }, 0.04)
    near(f.roll / DEG, r, 0.3, 'roll'); near(f.pitch / DEG, p, 0.3, 'pitch')
    near(Math.cos(f.heading - a[2]), 1, 1e-4, 'heading'); near(f.rate, 0, 0.002, 'rate')
  }
})

test('turn to starboard: heading follows without lag, rate is positive', () => {
  const f = new AttitudeFilter()
  let yaw = 0; const rate = 6 * DEG
  for (let i = 0; i < 25 * 30; i++) {
    f.update({ acc: accAt(0, 0, yaw), gyro: [0, 0, rate], mag: magAt(0, 0, yaw) }, 0.04)
    yaw += rate * 0.04
  }
  near(Math.sin(f.heading - yaw), 0, 1 * DEG, 'heading'); near(f.rate, rate, 0.003, 'rate')
})

test('rolling follows the gyro when gravity is unusable', () => {
  const f = new AttitudeFilter()
  f.update({ acc: accAt(0, 0, 0), gyro: [0, 0, 0], mag: null }, 0)
  for (let i = 0; i < 25; i++) f.update({ acc: [0, 0, -3], gyro: [20 * DEG, 0, 0], mag: null }, 0.04)
  near(f.roll / DEG, 20, 0.5); assert.strictEqual(f.heading, null)
})

test('mounting and leveling', () => {
  assert.deepStrictEqual(apply(mounting('+X', '+Z'), [1, 2, 3]).map((v) => v + 0), [1, -2, -3])
  assert.deepStrictEqual(apply(mounting('-Y', '+X'), [1, 2, 3]).map((v) => v + 0), [-2, 3, -1])
  assert.throws(() => mounting('+X', '-X'))
  const d = apply(leveling(0.3, -0.2), toBody([0, 0, 1], 0.3, -0.2, 0))
  near(d[2], 1, 1e-9)
})

test('compass calibration finds the offset, and needs the full circle', () => {
  const c = new CompassCalibration()
  const turn = (from, to) => {
    for (let y = from; y < to; y += 0.5) {
      const m = magAt(3 * DEG * Math.sin(y), 0, y * DEG)
      c.add([m[0] + 30 + Math.sin(y * 7) * 0.4, m[1] - 12, m[2] + 5])
    }
  }
  turn(0, 200); assert.strictEqual(c.check(), false)
  turn(200, 365); assert.strictEqual(c.check(), true)
  const { offset } = c.result()
  near(offset[0], 30, 0.7); near(offset[1], -12, 0.7)
  const still = new CompassCalibration()
  for (let i = 0; i < 5000; i++) still.add([20 + Math.sin(i) * 1.5, Math.cos(i * 1.7) * 1.5, 40])
  assert.strictEqual(still.check(), false)
})

// Expected values: Bosch BME68x_SensorAPI (floating point) with the same registers.
test('BME680 compensation matches the Bosch library', () => {
  const a = Buffer.alloc(25); const b = Buffer.alloc(16)
  a.writeInt16LE(26370, 1); a.writeInt8(3, 3); a.writeUInt16LE(36382, 5); a.writeInt16LE(-10350, 7); a.writeInt8(88, 9)
  a.writeInt16LE(7102, 11); a.writeInt16LE(-120, 13); a.writeInt8(44, 15); a.writeInt8(30, 16)
  a.writeInt16LE(-50, 19); a.writeInt16LE(-2600, 21); a[23] = 30
  b.set([1010 >> 4, ((1010 & 15) << 4) | (791 & 15), 791 >> 4, 0, 45, 20, 120]); b.writeInt8(-100, 7); b.writeUInt16LE(26125, 8)
  b.writeInt16LE(-15000, 10); b.writeInt8(-30, 12); b.writeInt8(18, 13)
  const cal = parseCalibration(a, b, Buffer.from([40, 0, 0x10, 0, 0x30]))
  const [t, p, h] = [490000, 370000, 20000]
  const d = Buffer.alloc(15)
  d.set([p >> 12, (p >> 4) & 255, (p & 15) << 4, t >> 12, (t >> 4) & 255, (t & 15) << 4], 2); d.writeUInt16BE(h, 8)
  const r = compensate(cal, d)
  near(r.temperature, 22.64 + 273.15, 0.01); near(r.pressure, 97088, 1); near(r.humidity, 0.3608, 0.0005)

  assert.strictEqual(heaterResistance(cal, 320, 22), 115)
  const gas = (adc, range, at) => { const e = Buffer.alloc(17); e[at] = adc >> 2; e[at + 1] = ((adc & 3) << 6) | 0x30 | range; return e }
  near(gasResistance(cal, gas(700, 5, 13)) / 217745.8, 1, 1e-5)
  near(gasResistance(cal, gas(300, 7, 13)) / 74801.7, 1, 1e-5)
  near(gasResistance({ ...cal, bme688: true }, gas(700, 5, 15)) / 1757939.9, 1, 1e-5)
  assert.strictEqual(gasResistance(cal, Buffer.alloc(17)), null)
})

test('air quality: warm-up, bad air, slow forgetting', () => {
  const q = new AirQuality()
  for (let i = 0; i < 29; i++) assert.strictEqual(q.update(50000, 60), null)
  q.update(100000, 60)
  near(q.update(100000, 60), 1, 1e-9)
  near(q.update(40000, 60), 0.4, 0.01)
  for (let i = 0; i < 60 * 24; i++) q.update(40000, 60)
  near(q.update(40000, 60), 0.44, 0.03, 'after a day')
  const restored = new AirQuality(100000)
  near(restored.update(50000, 1800), 0.5, 0.01, 'restored')
})

test('I2C helper reports a missing or wrong device', async () => {
  const missing = new I2cBus('/dev/does-not-exist')
  await assert.rejects(missing.read(0x68, 0, 1), /does-not-exist: No such file/)
  const wrong = new I2cBus('/dev/null')
  await assert.rejects(wrong.read(0x68, 0, 1), /Inappropriate ioctl/)
  wrong.close()
  const noPython = new I2cBus('/dev/null', 'python-missing')
  await assert.rejects(noPython.read(0x68, 0, 1), /not installed/)
})

function start(bus, settings) {
  const app = { data: {}, status: '', saved: null, errors: [],
    getSelfPath: () => undefined,
    handleMessage: (id, d) => d.updates[0].values?.forEach((v) => { app.data[v.path] = v.value }),
    setPluginStatus: (s) => { app.status = s }, setPluginError: (s) => { app.errors.push(s) },
    getDataDirPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'signalk-i2c-')),
    savePluginOptions: (o, cb) => { app.saved = structuredClone(o); cb() }, error: () => {} }
  const plugin = createPlugin(app, { openBus: () => bus })
  plugin.start(settings)
  return { app, plugin }
}

test('plugin with MPU-9250 publishes heel, trim and heading', async () => {
  const bus = new FakeBus()
  // Sensor X to the bow, Z up; heading 0, heel 10 degrees to starboard.
  const flip = (v) => [v[0], -v[1], -v[2]]
  bus.acc = flip(accAt(10 * DEG, 0, 0)); bus.mag = flip(magAt(10 * DEG, 0, 90 * DEG))
  const { app, plugin } = start(bus, { motion: { rate: 10 } })
  await wait(1200); plugin.stop()
  near(app.data['navigation.attitude'].roll / DEG, 10, 0.3)
  near(app.data['navigation.headingMagnetic'] / DEG, 90, 1)
  assert.match(app.status, /MPU-9250 is working, compass not calibrated/)
  assert.ok('environment.inside.temperature' in app.data)
  assert.ok(app.data['environment.inside.gasResistance'] > 0); assert.strictEqual(app.data['environment.inside.airQuality'], null)
  assert.deepStrictEqual(app.errors, [])
})

test('plugin with MPU-6500 publishes no heading and says so', async () => {
  const { app, plugin } = start(new FakeBus({ mpu: 0x70, bme: false }), {})
  await wait(1000); plugin.stop()
  assert.match(app.status, /BME680 not found/); assert.match(app.status, /MPU-6500 is working, this chip has no compass/)
  assert.ok(app.data['navigation.attitude']); assert.ok(!('navigation.headingMagnetic' in app.data))
})

// Calls a panel route the way Express would.
async function request(plugin, method, route, type = 'application/json') {
  const routes = {}
  plugin.registerWithRouter({ get: (p, f) => { routes['GET ' + p] = f }, post: (p, f) => { routes['POST ' + p] = f } })
  let code = 200; let body
  const res = { status: (c) => { code = c; return res }, json: (b) => { body = structuredClone(b) } }
  await routes[`${method} ${route}`]({ is: (t) => t === type }, res)
  return { code, body }
}

test('panel: set level stores the mounting angle', async () => {
  const bus = new FakeBus({ bme: false })
  bus.acc = ((v) => [v[0], -v[1], -v[2]])(accAt(4 * DEG, -3 * DEG, 0))
  const { app, plugin } = start(bus, { motion: { rate: 10 } })
  assert.strictEqual((await request(plugin, 'POST', '/level')).code, 503) // sensor not ready yet
  await wait(500)
  assert.strictEqual((await request(plugin, 'POST', '/level', 'text/plain')).code, 415)
  assert.strictEqual((await request(plugin, 'POST', '/level')).code, 200)
  near(app.saved.motion.rollOffset, 4, 0.1); near(app.saved.motion.pitchOffset, -3, 0.1)
  await wait(500)
  const { live } = (await request(plugin, 'GET', '/state')).body
  near(live.roll, 0, 0.2); near(live.pitch, 0, 0.2)
  near(app.data['navigation.attitude'].roll, 0, 0.003)
  plugin.stop()
  assert.strictEqual((await request(plugin, 'GET', '/state')).body.enabled, false)
})

test('panel: calibration shows the covered directions and stores the result', async () => {
  const bus = new FakeBus({ bme: false }); let y = 0
  let rate = 0; let last = Date.now()
  const turn = () => { const now = Date.now(); y += rate * (now - last) / 1000; last = now; bus.gyro = [0, 0, -rate]; const m = magAt(0, 0, y * DEG); bus.mag = [m[0] + 25, -(m[1] - 10), -m[2]] }
  turn()
  const { app, plugin } = start(bus, {})
  await wait(500)
  let state = (await request(plugin, 'POST', '/calibration/start')).body
  assert.strictEqual(state.calibration.active, true); assert.strictEqual(state.calibration.covered.length, 12)
  assert.strictEqual((await request(plugin, 'POST', '/level')).code, 409)
  state = (await request(plugin, 'POST', '/calibration/cancel')).body
  assert.strictEqual(state.calibration.active, false); assert.strictEqual(state.calibration.ok, false); assert.strictEqual(app.saved, null)

  await request(plugin, 'POST', '/calibration/start')
  rate = 90; const t = setInterval(turn, 10)
  await wait(5500); rate = 0; await wait(300); clearInterval(t)
  state = (await request(plugin, 'GET', '/state')).body
  plugin.stop()
  assert.strictEqual(state.calibration.ok, true); assert.ok(state.calibration.covered.every(Boolean)); assert.ok(state.calibration.deviation <= 3)
  near(app.saved.compass.offset[0], 25, 1); near(app.saved.compass.offset[1], -10, 1)
  near(state.live.heading, y % 360, 3, 'heading right after the calibration')
})

test('calibration: the ring matches the heading', () => {
  const c = new CompassCalibration()
  for (let y = -10; y < 100; y += 0.5) { const m = magAt(0, 0, y * DEG); c.add([m[0] + 30, m[1] - 12, m[2]]) }
  c.check()
  assert.deepStrictEqual(c.view().covered.map(Number), [1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0])
})

test('panel loads as a Module Federation container', async () => {
  const window = {}
  new Function('window', fs.readFileSync(path.join(__dirname, '../public/remoteEntry.js'), 'utf8'))(window)
  const React = {}
  window.signalk_i2c.init({ react: { '19.0.0': { get: async () => () => React } } })
  const module = (await window.signalk_i2c.get('./PluginConfigurationPanel'))()
  assert.strictEqual(typeof module.default, 'function')
})

// Boat with 3 m/s through the water. current: m/s north and east, correction: degrees.
function sail(fit, courses, { correction = 0, current = [0, 0], n = 40, speed = () => 3, pause = 0 } = {}) {
  let time = 0
  for (const h of courses) {
    for (let i = 0; i < n; i++) {
      const at = h + Math.sin(i * 7.3) * 2
      const dir = (at + correction) * DEG
      const v = [speed(h) * Math.cos(dir) + current[0], speed(h) * Math.sin(dir) + current[1]]
      fit.add(((at + 360) % 360) * DEG, Math.atan2(v[1], v[0]), Math.hypot(...v), time++)
    }
    time += pause
  }
  return fit.result()
}

test('GPS correction removes the current, and needs opposite directions', () => {
  const current = [0.6, -0.8]
  const angle = (courses, o) => sail(new GpsCorrection(), courses, { current, ...o })
  assert.strictEqual(angle([40]), null)
  assert.strictEqual(angle([40, 130]), null)
  assert.strictEqual(angle([40, 220], { pause: 4000 }), null, 'too long ago')
  assert.strictEqual(angle([40, 220], { n: 20 }), null, 'too short')
  for (const correction of [-170, -12, 0, 7.5, 95]) {
    for (const courses of [[40, 220], [10, 175], [0, 120, 240]]) {
      const r = angle(courses, { correction })
      near(r.correction / DEG, correction, 0.5); near(r.current, 1, 0.05)
    }
  }
  near(angle([90, 270], { correction: 5, speed: (h) => h > 180 ? 2.7 : 3 }).correction / DEG, 5, 0.5)
  near(angle([90, 90, 90, 90, 90, 270], { correction: 5 }).correction / DEG, 5, 0.5)
})

test('magnetic variation', () => {
  near(variation({ latitude: 54.3, longitude: 10.1 }, new Date('2026-12-28')) / DEG, 4.4, 0.3)
  assert.ok(Number.isFinite(variation({ latitude: 54.3, longitude: 10.1 }, new Date('2035-01-01'))))
})

test('plugin corrects the heading with GPS under way, without any action', async (t) => {
  const real = process.hrtime.bigint
  t.mock.method(process.hrtime, 'bigint', () => real() * 25n) // 25 times faster
  const bus = new FakeBus({ bme: false })
  bus.acc = [0, 0, 1]
  const { app, plugin } = start(bus, { compass: { offset: [0.01, 0, 0] } })
  let gps = {}; app.getSelfPath = (p) => gps[p]
  const place = { latitude: 54.3, longitude: 10.1 }
  const go = async (compass, ms) => {
    gps = {}
    bus.mag = ((v) => [v[0], -v[1], -v[2]])(magAt(0, 0, compass * DEG))
    await wait(1500)
    // The sensor points 8 degrees too far to port, no current.
    const course = (compass + 8) * DEG + variation(place)
    const timer = setInterval(() => { gps = {
      'navigation.position': { value: place }, 'navigation.speedOverGround': { value: 3 },
      'navigation.courseOverGroundTrue': { value: course, timestamp: String(Math.random()) } } }, 10)
    await wait(ms); clearInterval(timer)
  }
  await go(30, 4000)
  assert.strictEqual(app.saved, null)
  assert.strictEqual((await request(plugin, 'GET', '/state')).body.gps.state, 'measuring')
  await go(210, 4000)
  near(app.saved.compass.headingOffset, 8, 1)
  assert.ok(app.saved.compass.gpsCorrected)
  near((await request(plugin, 'GET', '/state')).body.live.heading, 218, 1.5)
  plugin.stop()
})
