'use strict'

// Boat frame: x to the bow, y to starboard, z down.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
]
const norm = (a) => Math.sqrt(dot(a, a))
const unit = (a) => { const n = norm(a); return a.map((v) => v / n) }
const wrap2pi = (a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
const axis = (name) => {
  const v = [0, 0, 0]
  v['xyz'.indexOf(name[1].toLowerCase())] = name[0] === '-' ? -1 : 1
  return v
}

/** Rows turn sensor axes into boat axes. bow/up: sensor axes such as "+X". */
function mounting(bow, up) {
  const x = axis(bow)
  const z = axis(up).map((v) => -v)
  if (dot(x, z) !== 0) throw new Error('"Axis to the bow" and "Axis up" must be different axes')
  return [x, cross(z, x), z]
}

const apply = (m, v) => m.map((row) => dot(row, v))

/** Rotation that turns the boat level when the sensor shows this roll and pitch. */
function leveling(roll, pitch) {
  const [sr, cr, sp, cp] = [Math.sin(roll), Math.cos(roll), Math.sin(pitch), Math.cos(pitch)]
  return [[cp, sp * sr, sp * cr], [0, cr, -sr], [-sp, cp * sr, cp * cr]]
}

/**
 * Mahony filter. Keeps the earth axes "down" and "east" as seen from the boat,
 * turns them with the gyro and pulls them slowly towards gravity and magnetic field.
 */
class AttitudeFilter {
  constructor({ kp = 0.5, ki = 0.02 } = {}) {
    this.kp = kp
    this.ki = ki
    this.bias = [0, 0, 0]
    this.down = null
    this.east = null
    this.magnetic = false
    this.rate = 0
    this.age = 0
  }

  update({ acc, gyro, mag }, dt) {
    const g = norm(acc)
    // Skip gravity in hard slamming; the gyro bridges the gap.
    const down = g > 0.8 && g < 1.2 ? acc.map((v) => -v / g) : null
    if (!this.down) {
      if (!down) return
      this.down = down
      this.east = unit(cross(down, Math.abs(down[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]))
    }
    let east = null
    if (mag) {
      const e = cross(this.down, mag)
      if (norm(e) > 1) east = unit(e)
    }
    if (east && !this.magnetic) {
      this.east = east
      this.magnetic = true
    }

    const e = [0, 0, 0]
    const add = (v) => v.forEach((x, i) => { e[i] += x })
    if (down) add(cross(down, this.down))
    if (east) add(cross(east, this.east))

    // Learn the gyro offset faster during the first half minute.
    this.age += dt
    const ki = this.age < 30 ? this.ki * 5 : this.ki
    this.bias = this.bias.map((b, i) => Math.max(-0.2, Math.min(0.2, b - ki * e[i] * dt)))
    const w = gyro.map((v, i) => v - this.bias[i])
    const turn = w.map((v, i) => (v + this.kp * e[i]) * dt)
    this.down = unit(rotate(this.down, turn))
    const ea = rotate(this.east, turn)
    const d = dot(ea, this.down)
    this.east = unit(ea.map((v, i) => v - d * this.down[i]))

    const a = 1 - Math.exp(-dt / 1)
    this.rate += a * (dot(w, this.down) - this.rate)
  }

  get roll() { return Math.atan2(this.down[1], this.down[2]) }

  get pitch() { return Math.asin(Math.max(-1, Math.min(1, -this.down[0]))) }

  /** Magnetic heading, or null without a compass. */
  get heading() {
    if (!this.magnetic) return null
    const north = cross(this.east, this.down)
    return wrap2pi(Math.atan2(this.east[0], north[0]))
  }
}

// An earth-fixed vector seen from a body that turns by the angle vector t.
function rotate(v, t) {
  const angle = norm(t)
  if (angle < 1e-12) return v
  const k = t.map((x) => -x / angle)
  const [s, c] = [Math.sin(angle), Math.cos(angle)]
  const kv = cross(k, v)
  const f = dot(k, v) * (1 - c)
  return v.map((x, i) => x * c + kv[i] * s + k[i] * f)
}

module.exports = { AttitudeFilter, mounting, leveling, apply, wrap2pi, dot, cross, norm }
