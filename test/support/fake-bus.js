'use strict'
// Register level simulation of both chips.
class FakeBus {
  constructor({ mpu = 0x71, bme = true } = {}) {
    this.failure = null
    this.writes = []
    this.acc = [0, 0, 1]; this.gyro = [0, 0, 0]; this.mag = [20, 0, 40] // sensor axes: g, deg/s, uT (accelerometer axes)
    this.regs = {}
    if (mpu) this.regs[0x68] = Object.assign(new Uint8Array(256), { 0x75: mpu })
    if (mpu && mpu !== 0x70) this.regs[0x0c] = Object.assign(new Uint8Array(256), { 0: 0x48, 2: 1, 0x10: 128, 0x11: 128, 0x12: 128 })
    if (bme) this.regs[0x77] = Object.assign(new Uint8Array(256), { 0xd0: 0x61, 0x1d: 0x80, 0x2a: 128, 0x2b: 0x35 })
  }
  async read(addr, reg, len) {
    if (this.failure) throw this.failure
    const r = this.regs[addr]
    if (!r) throw new Error('Remote I/O error')
    if (addr === 0x68 && reg === 0x3b) {
      const b = Buffer.alloc(14)
      this.acc.forEach((v, i) => b.writeInt16BE(Math.round(v * 16384 * 0.9999), i * 2))
      this.gyro.forEach((v, i) => b.writeInt16BE(Math.round(v * 131), 8 + i * 2))
      return b
    }
    if (addr === 0x0c && reg === 0x02) {
      const b = Buffer.alloc(8); b[0] = 1
      const [x, y, z] = this.mag
      ;[y, x, -z].forEach((v, i) => b.writeInt16LE(Math.round(v / 0.15), 1 + i * 2))
      return b
    }
    return Buffer.from(r.slice(reg, reg + len))
  }
  async write(addr, reg, ...data) {
    if (!this.regs[addr]) throw new Error('Remote I/O error')
    this.writes.push([addr, reg, ...data])
  }
  close() { this.failure = this.failure || new Error('closed') }
}
module.exports = { FakeBus }
