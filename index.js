'use strict'

const fs = require('fs')
const path = require('path')
const { setTimeout: sleep } = require('timers/promises')
const { I2cBus } = require('./lib/i2c')
const { Bme680 } = require('./lib/bme680')
const { AirQuality, WARM_UP_S } = require('./lib/air-quality')
const { Mpu } = require('./lib/mpu')
const { AttitudeFilter, mounting, leveling, apply, wrap2pi } = require('./lib/attitude')
const { CompassCalibration } = require('./lib/calibration')
const { GpsCorrection, variation } = require('./lib/gps-correction')

const DEG = Math.PI / 180
const SAMPLE_MS = 40
const RETRY_MS = 10000
const GAS_INTERVAL_S = 60
const SAVE_INTERVAL_S = 3600
const CALIBRATION_TIMEOUT_S = 900
// When GPS is good enough to check the compass
const GPS_MIN_SPEED = 1.5 // m/s
const GPS_MAX_TURN = 1.5 // degrees per second, the GPS course lags behind in a turn
const GPS_STEADY_S = 5
const GPS_LOST_S = 10
const AXES = ['+X', '-X', '+Y', '-Y', '+Z', '-Z']

module.exports = function (app, { openBus = (device) => new I2cBus(device) } = {}) {
  let run = null

  const plugin = {
    id: 'signalk-i2c',
    name: 'I2C sensors',
    description: 'BME680 climate and MPU-9250/6500 motion sensors: temperature, humidity, pressure, heel, trim, heading'
  }

  plugin.schema = {
    type: 'object',
    properties: {
      device: { type: 'string', title: 'I2C device', default: '/dev/i2c-1' },
      climate: {
        type: 'object',
        title: 'BME680',
        properties: {
          enabled: { type: 'boolean', title: 'Enabled', default: true },
          interval: { type: 'number', title: 'Interval in seconds', default: 10, minimum: 1 },
          zone: { type: 'string', title: 'Zone for temperature and humidity', description: 'Published as environment.<zone>', default: 'inside' },
          temperatureOffset: { type: 'number', title: 'Temperature correction in °C', description: 'Next to the Pi the sensor reads too high, for example -3', default: 0 },
          airQuality: { type: 'boolean', title: 'Measure air quality', description: 'Compares with the cleanest air of the last days. First value after 30 minutes', default: true }
        }
      },
      motion: {
        type: 'object',
        title: 'MPU-9250 / MPU-6500',
        properties: {
          enabled: { type: 'boolean', title: 'Enabled', default: true },
          rate: { type: 'number', title: 'Updates per second', default: 2, minimum: 0.2, maximum: 10 },
          bow: { type: 'string', title: 'Sensor axis to the bow', description: 'The axes are printed on the sensor board', enum: AXES, default: '+X' },
          up: { type: 'string', title: 'Sensor axis up', enum: AXES, default: '+Z' },
          rollOffset: { type: 'number', title: 'Measured heel when level, in degrees', default: 0 },
          pitchOffset: { type: 'number', title: 'Measured trim when level, in degrees', default: 0 }
        }
      },
      compass: {
        type: 'object',
        title: 'Compass (MPU-9250 only)',
        properties: {
          enabled: { type: 'boolean', title: 'Enabled', default: true },
          gpsCorrection: { type: 'boolean', title: 'Correct with GPS', description: 'Finds the heading correction by itself while the boat is under way', default: true },
          headingOffset: { type: 'number', title: 'Heading correction in degrees', description: 'Changed by the plugin while "Correct with GPS" is on', default: 0 },
          gpsCorrected: { type: 'string', title: 'Last correction with GPS', default: '' },
          offset: { type: 'array', title: 'Calibration result (magnetic offset in µT)', items: { type: 'number' }, default: [0, 0, 0] }
        }
      }
    }
  }

  plugin.start = function (settings) {
    const options = withDefaults(plugin.schema, settings)
    // calibration: the running or last one. live: current values for the panel.
    const me = { options, stopped: false, status: {}, bus: null, live: null, climate: null, calibration: null, gps: null, level: null }
    run = me
    loop(me, options).catch((err) => app.setPluginError(err.message))
  }

  plugin.stop = function () {
    if (!run) return
    run.stopped = true
    if (run.bus) run.bus.close()
    run = null
  }

  async function loop(me, options) {
    while (!me.stopped) {
      try {
        me.status = {}
        me.bus = openBus(options.device)
        await Promise.all([climate(me, me.bus, options), motion(me, me.bus, options)])
        return // both switched off
      } catch (err) {
        if (me.stopped) return
        app.setPluginError(err.message)
      } finally {
        if (me.bus) me.bus.close()
      }
      await sleep(RETRY_MS, undefined, { ref: false })
    }
  }

  function status(me, key, text) {
    if (me.stopped || me.status[key] === text) return
    me.status[key] = text
    app.setPluginStatus(Object.values(me.status).join('. '))
  }

  // Looks for a sensor until it answers; a broken bus ends the whole loop.
  async function find(me, bus, type, key, name) {
    for (;;) {
      const sensor = await type.find(bus)
      if (sensor || me.stopped) return sensor
      status(me, key, `${name} not found on the I2C bus`)
      await sleep(RETRY_MS, undefined, { ref: false })
    }
  }

  async function climate(me, bus, options) {
    const o = options.climate
    if (!o.enabled) return
    const air = new AirQuality(loadBaseline())
    let lastGas = null
    let lastSave = seconds()
    publishMeta(o)
    while (!me.stopped) {
      const sensor = await find(me, bus, Bme680, 'climate', 'BME680')
      try {
        await sensor?.init()
        while (!me.stopped) {
          const now = seconds()
          const gas = o.airQuality && (lastGas === null || now - lastGas >= GAS_INTERVAL_S)
          const d = await sensor.read({ gas })
          const values = [
            [`environment.${o.zone}.temperature`, round(d.temperature + o.temperatureOffset, 2)],
            [`environment.${o.zone}.relativeHumidity`, round(d.humidity, 3)],
            ['environment.outside.pressure', Math.round(d.pressure)]
          ]
          if (gas) {
            if (d.gasResistance !== null) {
              const quality = air.update(d.gasResistance, lastGas === null ? 0 : now - lastGas)
              values.push([`environment.${o.zone}.gasResistance`, Math.round(d.gasResistance)])
              values.push([`environment.${o.zone}.airQuality`, quality && round(quality, 2)])
            }
            lastGas = now
            if (air.baseline && now - lastSave >= SAVE_INTERVAL_S) {
              lastSave = now
              saveBaseline(air.baseline)
            }
          }
          publish(values)
          me.climate = {
            temperature: round(d.temperature + o.temperatureOffset - 273.15, 1),
            humidity: Math.round(d.humidity * 100),
            pressure: round(d.pressure / 100, 1),
            airQuality: gas ? values.find(([p]) => p.endsWith('.airQuality'))?.[1] ?? null : me.climate?.airQuality ?? null,
            airReadyIn: o.airQuality ? Math.max(0, Math.ceil((WARM_UP_S - air.age) / 60)) : null
          }
          status(me, 'climate', o.airQuality && air.age < WARM_UP_S
            ? 'BME680 is working, air quality follows after 30 minutes' : 'BME680 is working')
          await sleep(o.interval * 1000, undefined, { ref: false })
        }
      } catch (err) {
        if (me.stopped || bus.failure) throw err
        me.climate = null
        status(me, 'climate', `BME680: ${err.message}`)
        await sleep(RETRY_MS, undefined, { ref: false })
      }
    }
  }

  async function motion(me, bus, options) {
    const o = options.motion
    if (!o.enabled) return
    const mount = mounting(o.bow, o.up)
    while (!me.stopped) {
      const sensor = await find(me, bus, Mpu, 'motion', 'MPU-9250/6500')
      try {
        await sensor?.init()
        if (!me.stopped) await measure(me, options, sensor, mount)
      } catch (err) {
        if (me.stopped) throw err
        me.live = null
        if (me.calibration?.active) endCalibration(me, false, 'The connection to the sensor was lost')
        if (me.stopped || bus.failure) throw err
        status(me, 'motion', `${sensor.model}: ${err.message}`)
        publish([['navigation.attitude', null], ['navigation.headingMagnetic', null], ['navigation.rateOfTurn', null]])
        await sleep(RETRY_MS, undefined, { ref: false })
      }
    }
  }

  async function measure(me, options, sensor, mount) {
    const o = options.motion
    const c = options.compass
    const useCompass = sensor.hasCompass && c.enabled
    const filter = new AttitudeFilter()
    const gps = useCompass && c.gpsCorrection ? { fit: new GpsCorrection(), steadySince: 0, timestamp: null, state: 'uncalibrated' } : null
    me.gps = gps
    let level = leveling(o.rollOffset * DEG, o.pitchOffset * DEG)
    let last = null
    let lastPublished = 0
    let age = 0

    const text = !sensor.hasCompass
      ? `${sensor.model} is working, this chip has no compass`
      : !c.enabled ? `${sensor.model} is working, compass switched off`
        : c.offset.some((v) => v) ? `${sensor.model} is working` : `${sensor.model} is working, compass not calibrated`
    status(me, 'motion', text)

    while (!me.stopped) {
      const started = Date.now()
      const raw = await sensor.read()
      const now = process.hrtime.bigint()
      const dt = last === null ? 0 : Math.min(1, Number(now - last) / 1e9)
      last = now
      age += dt

      const boat = (v) => apply(level, apply(mount, v))
      const mag = useCompass && raw.mag ? boat(raw.mag) : null
      filter.update({
        acc: boat(raw.acc),
        gyro: boat(raw.gyro),
        // While calibrating, the old offset would teach the filter a wrong gyro offset.
        mag: mag && !me.calibration?.active && mag.map((v, i) => v - c.offset[i])
      }, dt)

      if (me.level && age > 5 && filter.down) {
        // Combine with the correction already in use: measure without it.
        const plain = apply(transpose(level), filter.down)
        o.rollOffset = round(Math.atan2(plain[1], plain[2]) / DEG, 2)
        o.pitchOffset = round(Math.asin(-plain[0]) / DEG, 2)
        // The magnetic offset belongs to the old axes, so turn it along.
        const next = leveling(o.rollOffset * DEG, o.pitchOffset * DEG)
        c.offset = apply(next, apply(transpose(level), c.offset)).map((v) => round(v, 2))
        level = next
        gps?.fit.clear()
        c.gpsCorrected = ''
        save(options)
        filter.down = null
        filter.magnetic = false
        me.level.resolve()
        me.level = null
      }

      const calibration = me.calibration?.active ? me.calibration : null
      if (calibration && mag && filter.down) {
        calibration.fit.add(mag)
        if (seconds() >= calibration.nextCheck) {
          calibration.nextCheck = seconds() + 1
          const done = calibration.fit.check()
          status(me, 'motion', 'Compass calibration is running')
          if (done) {
            const { offset, error } = calibration.fit.fit
            c.offset = offset.map((v) => round(v, 2))
            c.gpsCorrected = ''
            calibration.deviation = Math.max(1, Math.round(error / DEG))
            endCalibration(me, true, `Compass calibrated, deviation about ${calibration.deviation}°`)
            save(options)
            filter.magnetic = false
            gps?.fit.clear()
          } else if (seconds() - calibration.started > CALIBRATION_TIMEOUT_S) {
            endCalibration(me, false, 'No usable full circle within 15 minutes')
          }
        }
      }

      if (gps && !calibration && filter.heading !== null) correctWithGps(gps, options, filter)

      me.live = {
        model: sensor.model,
        hasCompass: sensor.hasCompass,
        roll: filter.down && round(filter.roll / DEG, 1),
        pitch: filter.down && round(filter.pitch / DEG, 1),
        heading: filter.heading !== null && !me.calibration?.active
          ? round(wrap2pi(filter.heading + c.headingOffset * DEG) / DEG, 1) : null
      }

      if (filter.down && started - lastPublished >= 1000 / o.rate) {
        lastPublished = started
        const values = [
          ['navigation.attitude', { roll: round(filter.roll, 4), pitch: round(filter.pitch, 4), yaw: null }]
        ]
        // Without a compass the gyro drift around the vertical axis stays unknown.
        if (filter.heading !== null && !me.calibration?.active) {
          values.push(['navigation.rateOfTurn', round(filter.rate, 5)])
          values.push(['navigation.headingMagnetic', round(wrap2pi(filter.heading + c.headingOffset * DEG), 4)])
        }
        publish(values)
      }
      await sleep(Math.max(1, SAMPLE_MS - (Date.now() - started)), undefined, { ref: false })
    }
  }

  // Compares the compass with every new GPS value in the background.
  function correctWithGps(gps, options, filter) {
    const c = options.compass
    const now = seconds()
    if (Math.abs(filter.rate) > GPS_MAX_TURN * DEG) gps.steadySince = now
    // Without calibration the error differs in every direction.
    if (!c.offset.some((v) => v)) { gps.state = 'uncalibrated'; return }

    const course = app.getSelfPath('navigation.courseOverGroundTrue')
    const speed = app.getSelfPath('navigation.speedOverGround')?.value
    const position = app.getSelfPath('navigation.position')?.value
    if (!Number.isFinite(course?.value) || !Number.isFinite(speed) || !Number.isFinite(position?.latitude)) { gps.state = 'no-gps'; return }
    // Every GPS value counts once, at most one a second. Old values stay in Signal K when GPS fails.
    if (course.timestamp === gps.timestamp) {
      if (now - (gps.sampled ?? 0) > GPS_LOST_S) gps.state = 'no-gps'
      return
    }
    if (now - (gps.sampled ?? 0) < 0.9) return
    gps.timestamp = course.timestamp
    gps.sampled = now
    if (speed < GPS_MIN_SPEED) { gps.state = 'slow'; return }
    gps.state = 'measuring'
    if (now - gps.steadySince < GPS_STEADY_S) return

    gps.variation ??= variation(position)
    gps.fit.add(filter.heading, course.value - gps.variation, speed, now)
    const result = gps.fit.result()
    if (!result) return
    // Take over the first result, then only half of the difference, so that one bad trip does little harm.
    const difference = wrapPi(result.correction - c.headingOffset * DEG) / DEG
    c.headingOffset = round(wrapPi((c.headingOffset + (c.gpsCorrected ? difference / 2 : difference)) * DEG) / DEG, 1)
    c.gpsCorrected = new Date().toISOString()
    app.debug?.(`Heading correction from GPS: ${c.headingOffset} degrees, current ${round(result.current, 1)} m/s`)
    save(options)
    gps.fit.clear()
  }

  function endCalibration(me, ok, message) {
    Object.assign(me.calibration, { active: false, ok, message })
    status(me, 'motion', ok ? message : `Compass calibration stopped: ${message}. Previous values stay in use`)
  }

  // Data for the panel (public/remoteEntry.js), also while the plugin is disabled.
  function snapshot() {
    const me = run
    if (!me) return { enabled: false, options: withDefaults(plugin.schema, app.readPluginOptions?.()?.configuration) }
    const c = me.calibration
    return {
      enabled: true,
      options: me.options,
      live: me.live,
      climate: me.climate,
      gps: me.gps && { state: me.gps.state, corrected: me.options.compass.gpsCorrected },
      calibration: c && {
        active: c.active,
        ok: c.ok,
        message: c.message,
        deviation: c.deviation,
        remaining: Math.max(0, Math.round(c.started + CALIBRATION_TIMEOUT_S - seconds())),
        ...c.fit.view()
      }
    }
  }

  plugin.registerWithRouter = function (router) {
    const post = (path, action) => router.post(path, async (req, res) => {
      // Requiring JSON keeps other websites from posting forms to these routes.
      if (!req.is('application/json')) return res.status(415).json({ message: 'JSON required' })
      if (!run?.live) return res.status(503).json({ message: 'The motion sensor is not running' })
      try {
        await action(run)
        res.json(snapshot())
      } catch (err) {
        res.status(409).json({ message: err.message })
      }
    })
    router.get('/schema', (req, res) => res.json(plugin.schema))
    router.get('/state', (req, res) => res.json(snapshot()))
    post('/calibration/start', (me) => {
      if (!me.live.hasCompass) throw new Error(`The ${me.live.model} has no compass`)
      if (!me.options.compass.enabled) throw new Error('The compass is switched off in the settings')
      me.calibration = { active: true, fit: new CompassCalibration(), started: seconds(), nextCheck: 0 }
    })
    post('/calibration/cancel', (me) => {
      if (me.calibration?.active) endCalibration(me, false, 'Cancelled')
    })
    post('/level', (me) => {
      if (me.calibration?.active) throw new Error('Finish the compass calibration first')
      if (me.level) throw new Error('Already in progress')
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          me.level = null
          reject(new Error('The sensor did not answer'))
        }, 10000)
        me.level = { resolve: () => { clearTimeout(timer); resolve() } }
      })
    })
  }

  // The value for clean air survives a restart.
  function baselineFile() { return path.join(app.getDataDirPath(), 'air-quality.json') }

  function loadBaseline() {
    try {
      return JSON.parse(fs.readFileSync(baselineFile(), 'utf8')).baseline
    } catch {
      return null
    }
  }

  function saveBaseline(baseline) {
    fs.writeFile(baselineFile(), JSON.stringify({ baseline }), (err) => {
      if (err) app.error(`Air quality reference not saved: ${err.message}`)
    })
  }

  // These two paths are not part of the Signal K specification, so describe them.
  function publishMeta(o) {
    if (!o.airQuality) return
    app.handleMessage(plugin.id, {
      updates: [{
        meta: [
          { path: `environment.${o.zone}.airQuality`, value: { units: 'ratio', displayName: 'Air quality', description: 'Compared with the cleanest air of the last days, 1 is best' } },
          { path: `environment.${o.zone}.gasResistance`, value: { units: 'ohm', displayName: 'Gas resistance', description: 'BME680 gas sensor, lower means more vapours' } }
        ]
      }]
    })
  }

  function save(options) {
    app.savePluginOptions(options, (err) => {
      if (err) app.error(`Settings not saved: ${err.message}`)
    })
  }

  function publish(pairs) {
    app.handleMessage(plugin.id, {
      updates: [{ values: pairs.map(([path, value]) => ({ path, value })) }]
    })
  }

  return plugin
}

const seconds = () => Number(process.hrtime.bigint()) / 1e9
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const round = (v, digits) => Number(v.toFixed(digits))
const transpose = (m) => m[0].map((_, i) => m.map((row) => row[i]))

function withDefaults(schema, value) {
  if (schema.type !== 'object') return structuredClone(value ?? schema.default)
  return Object.fromEntries(Object.entries(schema.properties)
    .map(([k, s]) => [k, withDefaults(s, value?.[k])]))
}
