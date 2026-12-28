'use strict'

const geomagnetism = require('geomagnetism')

const SECTORS = 12
const MIN_SAMPLES = 30 // per direction, one a second
const MAX_SAMPLES = 60
const MAX_AGE_S = 3600 // current and boat speed change over time
const MAX_IMBALANCE = 0.3
const MAX_SCATTER = 0.1

/**
 * Finds the constant angle between compass and boat from GPS while the boat is under way.
 *
 * GPS shows where the boat moves, not where it points: current and leeway lie in
 * between. With v as velocity over ground and h as compass heading (complex numbers),
 *   v = k * e^(ih) + c
 * holds, where c is the current and the angle of k the heading correction. Both can
 * be separated as soon as the boat has moved in roughly opposite directions.
 */
class GpsCorrection {
  constructor() { this.clear() }

  clear() { this.sectors = Array.from({ length: SECTORS }, () => []) }

  /** Angles in rad, speed in m/s, time in s. heading: compass without the correction. */
  add(heading, course, speed, time) {
    const samples = this.sectors[Math.floor((heading / (2 * Math.PI) + 1) * SECTORS + 0.5) % SECTORS]
    samples.push({ time, e: [Math.cos(heading), Math.sin(heading)], v: [speed * Math.cos(course), speed * Math.sin(course)] })
    // Staying on one course must not outweigh the others.
    if (samples.length > MAX_SAMPLES) samples.shift()
    this.sectors = this.sectors.map((s) => s.filter((x) => time - x.time <= MAX_AGE_S))
  }

  /** Null until opposite directions are measured and fit together. */
  result() {
    const covered = this.sectors.filter((s) => s.length >= MIN_SAMPLES)
    if (covered.length < 2) return null
    const all = covered.flat()
    const mean = (f, list = all) => list.map(f).reduce(sum).map((x) => x / list.length)
    // Every direction counts the same here, no matter how long the boat went there.
    const centres = covered.map((s) => mean((x) => x.e, s))
    if (length(mean((x) => x, centres)) > MAX_IMBALANCE) return null

    const e = mean((x) => x.e)
    const v = mean((x) => x.v)
    const ve = mean((x) => times(x.v, conj(x.e)))
    const spread = 1 - length(e) ** 2
    const k = minus(ve, times(v, conj(e))).map((x) => x / spread)
    const c = minus(v, times(k, e))
    const rms = Math.sqrt(all.reduce((s, x) => s + length(minus(x.v, sum(times(k, x.e), c))) ** 2, 0) / all.length)
    if (!(rms / length(k) <= MAX_SCATTER)) return null
    return { correction: Math.atan2(k[1], k[0]), current: length(c) }
  }
}

const sum = (a, b) => [a[0] + b[0], a[1] + b[1]]
const minus = (a, b) => [a[0] - b[0], a[1] - b[1]]
const times = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]
const conj = (a) => [a[0], -a[1]]
const length = (a) => Math.hypot(a[0], a[1])

/** Magnetic variation in rad, east positive, from the World Magnetic Model. */
function variation({ latitude, longitude }, date = new Date()) {
  return geomagnetism.model(date, { allowOutOfBoundsModel: true }).point([latitude, longitude]).decl * Math.PI / 180
}

module.exports = { GpsCorrection, variation }
