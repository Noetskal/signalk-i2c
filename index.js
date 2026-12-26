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

const DEG = Math.PI / 180
const SAMPLE_MS = 40
const RETRY_MS = 10000
const GAS_INTERVAL_S = 60
const SAVE_INTERVAL_S = 3600
const CALIBRATION_TIMEOUT_S = 900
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
          setLevel: { type: 'boolean', title: 'Set level now', description: 'Tick and save while the boat lies level. Switches itself off again', default: false },
          rollOffset: { type: 'number', title: 'Measured heel when level, in degrees', default: 0 },
          pitchOffset: { type: 'number', title: 'Measured trim when level, in degrees', default: 0 }
        }
      },
      compass: {
        type: 'object',
        title: 'Compass (MPU-9250 only)',
        properties: {
          enabled: { type: 'boolean', title: 'Enabled', default: true },
          calibrate: { type: 'boolean', title: 'Calibrate now', description: 'Tick and save, then motor slowly through a bit more than one full circle in calm water. Switches itself off again', default: false },
          headingOffset: { type: 'number', title: 'Heading correction in degrees', default: 0 },
          offset: { type: 'array', title: 'Calibration result (magnetic offset in µT)', items: { type: 'number' }, default: [0, 0, 0] }
        }
      }
    }
  }

  plugin.start = function (settings) {
    const options = withDefaults(plugin.schema, settings)
    const me = { stopped: false, status: {}, bus: null }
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
          status(me, 'climate', o.airQuality && air.age < WARM_UP_S
            ? 'BME680 is working, air quality follows after 30 minutes' : 'BME680 is working')
          await sleep(o.interval * 1000, undefined, { ref: false })
        }
      } catch (err) {
        if (me.stopped || bus.failure) throw err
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
    let level = leveling(o.rollOffset * DEG, o.pitchOffset * DEG)
    let calibration = null
    if (c.calibrate && useCompass) calibration = new CompassCalibration()
    let last = null
    let lastPublished = 0
    let age = 0
    let nextCheck = 0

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
        mag: mag && mag.map((v, i) => v - c.offset[i])
      }, dt)

      if (o.setLevel && age > 5 && filter.down) {
        // Combine with the correction already in use: measure without it.
        const plain = apply(transpose(level), filter.down)
        o.rollOffset = round(Math.atan2(plain[1], plain[2]) / DEG, 2)
        o.pitchOffset = round(Math.asin(-plain[0]) / DEG, 2)
        o.setLevel = false
        // The magnetic offset belongs to the old axes, so turn it along.
        const next = leveling(o.rollOffset * DEG, o.pitchOffset * DEG)
        c.offset = apply(next, apply(transpose(level), c.offset)).map((v) => round(v, 2))
        level = next
        save(options)
        filter.down = null
        filter.magnetic = false
      }

      if (calibration && mag && filter.down) {
        calibration.add(mag)
        if (age >= nextCheck) {
          nextCheck = age + 1
          const done = calibration.check()
          status(me, 'motion', `Compass calibration: ${Math.round(calibration.progress * 100)} % of the directions`)
          if (done || age > CALIBRATION_TIMEOUT_S) {
            status(me, 'motion', finishCalibration(calibration, done, options))
            calibration = null
            filter.magnetic = false
          }
        }
      }

      if (filter.down && started - lastPublished >= 1000 / o.rate) {
        lastPublished = started
        const values = [
          ['navigation.attitude', { roll: round(filter.roll, 4), pitch: round(filter.pitch, 4), yaw: null }]
        ]
        // Without a compass the gyro drift around the vertical axis stays unknown.
        if (filter.heading !== null && !calibration) {
          values.push(['navigation.rateOfTurn', round(filter.rate, 5)])
          values.push(['navigation.headingMagnetic', round(wrap2pi(filter.heading + c.headingOffset * DEG), 4)])
        }
        publish(values)
      }
      await sleep(Math.max(1, SAMPLE_MS - (Date.now() - started)), undefined, { ref: false })
    }
  }

  function finishCalibration(calibration, done, options) {
    options.compass.calibrate = false
    let text
    try {
      if (!done) throw new Error('no usable full circle within 15 minutes')
      const { offset, error } = calibration.result()
      options.compass.offset = offset.map((v) => round(v, 2))
      text = `Compass calibrated, deviation about ${Math.max(1, Math.round(error / DEG))}°`
    } catch (err) {
      text = `Compass calibration failed: ${err.message}. Previous values stay in use`
    }
    save(options)
    return text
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
const round = (v, digits) => Number(v.toFixed(digits))
const transpose = (m) => m[0].map((_, i) => m.map((row) => row[i]))

function withDefaults(schema, value) {
  if (schema.type !== 'object') return structuredClone(value ?? schema.default)
  return Object.fromEntries(Object.entries(schema.properties)
    .map(([k, s]) => [k, withDefaults(s, value?.[k])]))
}
