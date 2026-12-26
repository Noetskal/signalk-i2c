'use strict'

const { setTimeout: sleep } = require('timers/promises')

const ADDRESSES = [0x76, 0x77]
const CHIP_ID = 0x61

/** Bosch BME680/BME688: temperature, humidity and pressure. The gas heater stays off. */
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
    this.cal = parseCalibration(a, b)
    await this.bus.write(this.addr, 0x70, 0x08) // heater off
    await this.bus.write(this.addr, 0x71, 0x00) // no gas measurement
    await this.bus.write(this.addr, 0x72, 0x02) // humidity x2
    await this.bus.write(this.addr, 0x75, 0x00) // no IIR filter
  }

  async read() {
    // Temperature x4, pressure x8, one forced measurement (about 35 ms).
    await this.bus.write(this.addr, 0x74, (3 << 5) | (4 << 2) | 1)
    for (let i = 0; i < 20; i++) {
      await sleep(15)
      const d = await this.bus.read(this.addr, 0x1d, 15)
      if (d[0] & 0x80) return compensate(this.cal, d)
    }
    throw new Error('BME680 delivers no measurement')
  }
}

// a: registers 0x89..0xA1, b: registers 0xE1..0xF0
function parseCalibration(a, b) {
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
    h7: b.readInt8(B(0xe8))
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

module.exports = { Bme680, parseCalibration, compensate }
