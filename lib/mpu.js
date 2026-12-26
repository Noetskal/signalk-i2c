'use strict'

const { setTimeout: sleep } = require('timers/promises')

const ADDRESSES = [0x68, 0x69]
const MAG = 0x0c
const MODELS = { 0x70: 'MPU-6500', 0x71: 'MPU-9250', 0x73: 'MPU-9255' }
const DEG = Math.PI / 180

/** InvenSense MPU-6500/9250/9255. The 6500 has no magnetometer, so no compass. */
class Mpu {
  constructor(bus, addr, model) {
    this.bus = bus
    this.addr = addr
    this.model = model
    this.hasCompass = false
  }

  static async find(bus) {
    for (const addr of ADDRESSES) {
      try {
        const model = MODELS[(await bus.read(addr, 0x75, 1))[0]]
        if (model) return new Mpu(bus, addr, model)
      } catch (err) {
        if (bus.failure) throw err
      }
    }
    return null
  }

  async init() {
    const w = (reg, value) => this.bus.write(this.addr, reg, value)
    await w(0x6b, 0x80) // reset
    await sleep(100)
    await w(0x6b, 0x01) // wake up, best clock
    await sleep(50)
    await w(0x1a, 0x04) // gyro low pass 20 Hz
    await w(0x1b, 0x00) // gyro +-250 deg/s
    await w(0x1c, 0x00) // accelerometer +-2 g
    await w(0x1d, 0x04) // accelerometer low pass 20 Hz
    await w(0x6a, 0x00) // internal I2C master off
    await w(0x37, 0x02) // connect the magnetometer to the bus
    await sleep(10)
    this.hasCompass = await this._initMag()
  }

  async _initMag() {
    try {
      if ((await this.bus.read(MAG, 0x00, 1))[0] !== 0x48) return false
    } catch (err) {
      if (this.bus.failure) throw err
      return false
    }
    await this.bus.write(MAG, 0x0a, 0x00)
    await sleep(10)
    await this.bus.write(MAG, 0x0a, 0x0f) // factory sensitivity
    await sleep(10)
    const asa = await this.bus.read(MAG, 0x10, 3)
    this.magScale = [...asa].map((v) => ((v - 128) / 256 + 1) * 0.15)
    await this.bus.write(MAG, 0x0a, 0x00)
    await sleep(10)
    await this.bus.write(MAG, 0x0a, 0x16) // 16 bit, 100 Hz
    await sleep(20)
    return true
  }

  /** Sensor axes: acceleration in g, rotation in rad/s, magnetic field in uT (or null). */
  async read() {
    const d = await this.bus.read(this.addr, 0x3b, 14)
    const v = (i) => d.readInt16BE(i)
    const out = {
      acc: [v(0) / 16384, v(2) / 16384, v(4) / 16384],
      gyro: [v(8), v(10), v(12)].map((x) => (x / 131) * DEG),
      mag: null
    }
    if (this.hasCompass) {
      // ST1, six data bytes, ST2. Reading ST2 releases the next measurement.
      const m = await this.bus.read(MAG, 0x02, 8)
      if (m[0] & 0x01 && !(m[7] & 0x08)) {
        const [x, y, z] = [1, 3, 5].map((i, n) => m.readInt16LE(i) * this.magScale[n])
        out.mag = [y, x, -z] // the magnetometer is mounted turned inside the chip
      }
    }
    return out
  }
}

module.exports = { Mpu }
