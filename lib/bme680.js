'use strict'

const { setTimeout: sleep } = require('timers/promises')

const ADDRESSES = [0x76, 0x77]
const CHIP_ID = 0x61
const HEATER_C = 320
const HEATER_WAIT = 0x65 // 37 x 4 = 148 ms

/** Bosch BME680/BME688: temperature, humidity, pressure and gas resistance. */
class Bme680 {
  constructor(bus, addr) {
    this.bus = bus
    this.addr = addr
  }

  static async find(bus) {
    for (const addr of ADDRESSES) {
      try {
        if ((await bus.read(addr, 0xd0, 1))[0] === CHIP_ID) return new Bme680(bus, addr)
      } catch (err) {
        if (bus.failure) throw err
      }
    }
    return null
  }

  async init() {
    await this.bus.write(this.addr, 0xe0, 0xb6)
    await sleep(20)
    const a = await this.bus.read(this.addr, 0x89, 25)
    const b = await this.bus.read(this.addr, 0xe1, 16)
    const c = await this.bus.read(this.addr, 0x00, 5)
    this.cal = parseCalibration(a, b, c)
    this.ambient = 25
    await this.bus.write(this.addr, 0x64, HEATER_WAIT)
    await this.bus.write(this.addr, 0x72, 0x02) // humidity x2
    await this.bus.write(this.addr, 0x75, 0x00) // no IIR filter
  }

  /** gas: also heat the gas sensor, after the other values are taken. */
  async read({ gas = false } = {}) {
    if (gas) await this.bus.write(this.addr, 0x5a, heaterResistance(this.cal, HEATER_C, this.ambient))
    await this.bus.write(this.addr, 0x70, gas ? 0x00 : 0x08) // heater on or off
    await this.bus.write(this.addr, 0x71, !gas ? 0x00 : this.cal.bme688 ? 0x20 : 0x10)
    // Temperature x4, pressure x8, one forced measurement (about 35 ms, with gas 200 ms).
    await this.bus.write(this.addr, 0x74, (3 << 5) | (4 << 2) | 1)
    for (let i = 0; i < 40; i++) {
      await sleep(15)
      const d = await this.bus.read(this.addr, 0x1d, 17)
      if (!(d[0] & 0x80)) continue
      const res = compensate(this.cal, d)
      this.ambient = res.temperature - 273.15
      res.gasResistance = gas ? gasResistance(this.cal, d) : null
      return res
    }
    throw new Error('BME680 delivers no measurement')
  }
}

// a: registers 0x89..0xA1, b: registers 0xE1..0xF0, c: registers 0x00..0x04
function parseCalibration(a, b, c) {
  const A = (reg) => reg - 0x89
  const B = (reg) => reg - 0xe1
  return {
    t1: b.readUInt16LE(B(0xe9)),
    t2: a.readInt16LE(A(0x8a)),
    t3: a.readInt8(A(0x8c)),
    p1: a.readUInt16LE(A(0x8e)),
    p2: a.readInt16LE(A(0x90)),
    p3: a.readInt8(A(0x92)),
    p4: a.readInt16LE(A(0x94)),
    p5: a.readInt16LE(A(0x96)),
    p7: a.readInt8(A(0x98)),
    p6: a.readInt8(A(0x99)),
    p8: a.readInt16LE(A(0x9c)),
    p9: a.readInt16LE(A(0x9e)),
    p10: a.readUInt8(A(0xa0)),
    h1: (b[B(0xe3)] << 4) | (b[B(0xe2)] & 0x0f),
    h2: (b[B(0xe1)] << 4) | (b[B(0xe2)] >> 4),
    h3: b.readInt8(B(0xe4)),
    h4: b.readInt8(B(0xe5)),
    h5: b.readInt8(B(0xe6)),
    h6: b.readUInt8(B(0xe7)),
    h7: b.readInt8(B(0xe8)),
    g1: b.readInt8(B(0xed)),
    g2: b.readInt16LE(B(0xeb)),
    g3: b.readInt8(B(0xee)),
    bme688: b[B(0xf0)] === 1,
    heatValue: c.readInt8(0),
    heatRange: (c[2] & 0x30) >> 4,
    rangeError: c.readInt8(4) >> 4
  }
}

// Bosch floating point formulas. d: registers 0x1D..0x2B. Returns K, ratio, Pa.
function compensate(c, d) {
  const rawP = (d[2] << 12) | (d[3] << 4) | (d[4] >> 4)
  const rawT = (d[5] << 12) | (d[6] << 4) | (d[7] >> 4)
  const rawH = (d[8] << 8) | d[9]

  const t1 = (rawT / 16384 - c.t1 / 1024) * c.t2
  const t2 = (rawT / 131072 - c.t1 / 8192) ** 2 * c.t3 * 16
  const fine = t1 + t2
  const temp = fine / 5120

  let v1 = fine / 2 - 64000
  let v2 = v1 * v1 * (c.p6 / 131072)
  v2 += v1 * c.p5 * 2
  v2 = v2 / 4 + c.p4 * 65536
  v1 = ((c.p3 * v1 * v1) / 16384 + c.p2 * v1) / 524288
  v1 = (1 + v1 / 32768) * c.p1
  let p = 1048576 - rawP
  p = ((p - v2 / 4096) * 6250) / v1
  v1 = (c.p9 * p * p) / 2147483648
  v2 = p * (c.p8 / 32768)
  const v3 = (p / 256) ** 3 * (c.p10 / 131072)
  p += (v1 + v2 + v3 + c.p7 * 128) / 16

  const h1 = rawH - (c.h1 * 16 + (c.h3 / 2) * temp)
  const h2 = h1 * ((c.h2 / 262144) * (1 + (c.h4 / 16384) * temp + (c.h5 / 1048576) * temp * temp))
  const h = h2 + (c.h6 / 16384 + (c.h7 / 2097152) * temp) * h2 * h2

  return {
    temperature: temp + 273.15,
    pressure: p,
    humidity: Math.min(1, Math.max(0, h / 100))
  }
}

// Register value that heats the gas sensor to target degrees Celsius.
function heaterResistance(c, target, ambient) {
  const v1 = c.g1 / 16 + 49
  const v2 = (c.g2 / 32768) * 0.0005 + 0.00235
  const v5 = v1 * (1 + v2 * target) + (c.g3 / 1024) * ambient
  return Math.trunc(3.4 * (v5 * (4 / (4 + c.heatRange)) * (1 / (1 + c.heatValue * 0.002)) - 25)) & 0xff
}

const K1 = [0, 0, 0, 0, 0, -1, 0, -0.8, 0, 0, -0.2, -0.5, 0, -1, 0, 0]
const K2 = [0, 0, 0, 0, 0.1, 0.7, 0, -0.8, -0.1, 0, 0, 0, 0, 0, 0, 0]

// d: registers 0x1D..0x2D. Ohm, or null if the heater did not reach its temperature.
function gasResistance(c, d) {
  const [msb, lsb] = c.bme688 ? [d[15], d[16]] : [d[13], d[14]]
  if ((lsb & 0x30) !== 0x30) return null
  const adc = (msb << 2) | (lsb >> 6)
  const range = lsb & 0x0f
  if (c.bme688) return (1e6 * (262144 >> range)) / (4096 + 3 * (adc - 512))
  const v = (1340 + 5 * c.rangeError) * (1 + K1[range] / 100)
  return 1 / ((1 + K2[range] / 100) * 0.000000125 * (1 << range) * ((adc - 512) / v + 1))
}

module.exports = { Bme680, parseCalibration, compensate, heaterResistance, gasResistance }
