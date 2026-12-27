'use strict'

const { dot } = require('./attitude')

const SECTORS = 12
const MIN_POINTS = 30
const MAX_ERROR = 0.15

/**
 * Finds the constant magnetic offset (hard iron) while the boat turns a full circle.
 * Samples are in boat axes. On the water the boat turns around the vertical axis
 * only, so a circle is fitted across x and y; the vertical offset stays unknown.
 */
class CompassCalibration {
  constructor() {
    this.points = new Map()
    this.covered = Array(SECTORS).fill(false)
    this.fit = null
    this.last = null
  }

  add(mag) {
    this.last = mag
    // One sample per uT cell, so that waiting in one direction does not outweigh the rest.
    const key = `${Math.round(mag[0])},${Math.round(mag[1])}`
    if (!this.points.has(key)) this.points.set(key, mag)
  }

  /** Fits the samples so far. True once all directions are covered. */
  check() {
    this.covered = Array(SECTORS).fill(false)
    this.fit = null
    if (this.points.size < MIN_POINTS) return false
    try {
      this.fit = this.result()
    } catch {
      return false
    }
    // Sector 0 is centred on magnetic north, the next ones follow clockwise.
    for (const p of this.points.values()) {
      const heading = Math.atan2(this.fit.offset[1] - p[1], p[0] - this.fit.offset[0]) / (2 * Math.PI)
      this.covered[Math.floor((heading + 1) * SECTORS + 0.5) % SECTORS] = true
    }
    return this.covered.every(Boolean) && this.fit.error <= MAX_ERROR
  }

  /** For the panel: horizontal field in uT, x to the bow and y to starboard. */
  view() {
    const xy = (p) => p && [p[0], p[1]].map((v) => Math.round(v * 10) / 10)
    return {
      covered: this.covered,
      points: [...this.points.values()].map(xy),
      last: xy(this.last),
      centre: this.fit && xy(this.fit.offset),
      radius: this.fit && this.fit.radius
    }
  }

  /** Returns { offset: [x, y, 0], radius, error } with the error as a share of the field. */
  result() {
    const pts = [...this.points.values()]
    // Least squares circle: x^2 + y^2 = 2 a x + 2 b y + c
    const rows = pts.map((p) => [2 * p[0], 2 * p[1], 1])
    const rhs = pts.map((p) => p[0] ** 2 + p[1] ** 2)
    const ata = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((s, r) => s + r[i] * r[j], 0)))
    const atb = [0, 1, 2].map((i) => rows.reduce((s, r, n) => s + r[i] * rhs[n], 0))
    const sol = solve3(ata, atb)
    if (!sol) throw new Error('the magnetic field did not change')
    const [a, b, c] = sol
    const radius = Math.sqrt(c + a * a + b * b)
    if (!(radius > 5 && radius < 80)) throw new Error('implausible magnetic field')
    const rms = Math.sqrt(pts.reduce((s, p) => s + (Math.hypot(p[0] - a, p[1] - b) - radius) ** 2, 0) / pts.length)
    return { offset: [a, b, 0], radius, error: rms / radius }
  }
}

function solve3(m, v) {
  const det = (a) => dot(a[0], [
    a[1][1] * a[2][2] - a[1][2] * a[2][1],
    a[1][2] * a[2][0] - a[1][0] * a[2][2],
    a[1][0] * a[2][1] - a[1][1] * a[2][0]
  ])
  const d = det(m)
  if (Math.abs(d) < 1e-6) return null
  return [0, 1, 2].map((k) => det(m.map((row, i) => row.map((x, j) => (j === k ? v[i] : x)))) / d)
}

module.exports = { CompassCalibration }
