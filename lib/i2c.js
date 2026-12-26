'use strict'

const { spawn } = require('child_process')
const path = require('path')
const readline = require('readline')

const TIMEOUT_MS = 2000

/**
 * I2C bus through a small Python helper. The usual npm module (i2c-bus) has to
 * be compiled, and Signal K installs plugins with --ignore-scripts, so it would
 * be missing after every install or update.
 */
class I2cBus {
  constructor(device, python = 'python3') {
    this.pending = new Map()
    this.nextId = 1
    this.failure = null
    let stderr = ''
    this.child = spawn(python, ['-I', path.join(__dirname, 'i2c_helper.py'), device])
    this.child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-500) })
    this.child.stdin.on('error', () => {})
    this.child.on('error', (err) =>
      this._fail(err.code === 'ENOENT' ? 'python3 is not installed' : err.message))
    this.child.on('close', () => this._fail(stderr.trim() || 'I2C helper stopped'))
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      const res = JSON.parse(line)
      const p = this.pending.get(res.id)
      if (!p) return
      this.pending.delete(res.id)
      clearTimeout(p.timer)
      if (res.error) p.reject(Object.assign(new Error(res.error), { errno: res.errno }))
      else p.resolve(Buffer.from(res.data))
    })
  }

  _fail(message) {
    if (!this.failure) this.failure = new Error(message)
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(this.failure)
    }
    this.pending.clear()
  }

  _request(req) {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const timer = setTimeout(() => {
        this._fail('I2C bus does not answer')
        this.close()
      }, TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(JSON.stringify({ id, ...req }) + '\n')
    })
  }

  read(addr, reg, len) { return this._request({ addr, reg, len }) }

  write(addr, reg, ...data) { return this._request({ addr, reg, data }) }

  close() {
    this._fail('I2C bus closed')
    this.child.kill()
  }
}

module.exports = { I2cBus }
