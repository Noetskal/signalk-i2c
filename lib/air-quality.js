'use strict'

const WARM_UP_S = 30 * 60
const FORGET_S = 7 * 24 * 3600

/**
 * Relative air quality from the BME680 gas resistance. Vapours from cooking, solvents
 * or breath lower the resistance, so the highest recent value stands for clean air.
 */
class AirQuality {
  constructor(baseline = null) {
    this.baseline = baseline > 0 ? baseline : null
    this.age = 0
  }

  /** dt: seconds since the last value. Returns 0..1, or null while the sensor warms up. */
  update(resistance, dt) {
    this.age += dt
    if (this.age < WARM_UP_S) return null
    if (this.baseline === null) this.baseline = resistance
    // Follow better air within minutes, but not a single outlier. Forget it within a week.
    if (resistance > this.baseline) this.baseline += 0.2 * (resistance - this.baseline)
    else this.baseline += (1 - Math.exp(-dt / FORGET_S)) * (resistance - this.baseline)
    return Math.min(1, resistance / this.baseline)
  }
}

module.exports = { AirQuality, WARM_UP_S }
