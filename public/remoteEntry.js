/*
 * Plugin configuration panel for the Signal K Admin UI.
 * A hand-written Module Federation container: no build step, React comes from the host.
 */
;(function () {
  'use strict'
  var React = null
  var shared = null
  var API = '/plugins/signalk-i2c'
  var RAD = Math.PI / 180
  var SECTORS = 12

  var GREEN = '#10b981'
  var AMBER = '#f59e0b'
  var RED = '#ef4444'
  var BLUE = '#2563eb'
  var GREY = '#9ca3af'
  var LINE = '#d5dde5'
  var S = {
    root: { maxWidth: 680, fontSize: 14, color: '#333' },
    section: { margin: '28px 0 10px', fontSize: 13, fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: '#777' },
    card: { padding: '14px 18px', background: '#f8f9fa', border: '1px solid #dfe3e6', borderRadius: 10 },
    split: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 20 },
    side: { flex: '1 1 220px', minWidth: 0 },
    meta: { fontSize: 12, color: '#6b7280', overflowWrap: 'anywhere' },
    grid: { display: 'flex', flexWrap: 'wrap', gap: 10 },
    stat: { flex: '1 1 120px', textAlign: 'center' },
    view: { flex: '1 1 220px', textAlign: 'center' },
    big: { fontSize: 22, fontWeight: 700 },
    row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px', minHeight: 34, marginBottom: 6 },
    label: { flex: '0 0 230px', fontWeight: 500, color: '#555' },
    hint: { fontSize: 12, color: '#6b7280' },
    input: { width: 160, maxWidth: '100%', padding: '6px 10px', border: '1px solid #ccc', borderRadius: 6, background: '#fff', color: '#333' },
    checkbox: { width: 16, height: 16 },
    actions: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    button: { padding: '6px 14px', borderRadius: 6, border: '1px solid transparent', fontSize: 13, fontWeight: 600, cursor: 'pointer' },
    primary: { background: BLUE, color: '#fff' },
    secondary: { background: '#eef2f6', borderColor: LINE, color: '#374151' },
    disabled: { opacity: 0.5, cursor: 'not-allowed' },
    notice: { marginTop: 10, padding: '10px 14px', borderRadius: 8, border: '1px solid', fontSize: 13 },
    info: { background: '#eff6ff', borderColor: '#bfdbfe', color: '#1e40af' },
    good: { background: '#ecfdf5', borderColor: '#a7f3d0', color: '#065f46' },
    warn: { background: '#fffbeb', borderColor: '#fde68a', color: '#92400e' },
    bad: { background: '#fef2f2', borderColor: '#fecaca', color: '#991b1b' },
    bar: { height: 6, marginTop: 6, borderRadius: 3, background: LINE, overflow: 'hidden' }
  }

  function call (path, post) {
    var options = { credentials: 'include' }
    if (post) {
      options.method = 'POST'
      options.headers = { 'Content-Type': 'application/json' }
      options.body = '{}'
    }
    return fetch(API + path, options).then(function (res) {
      return res.json().catch(function () { return {} }).then(function (data) {
        if (res.status === 401 || res.status === 403) throw new Error('Please log in as admin.')
        if (!res.ok) throw new Error(data.message || 'Plugin not reachable (' + res.status + ')')
        return data
      })
    })
  }

  // Point on a circle, clockwise from the top.
  function polar (deg, r) { return [Math.sin(deg * RAD) * r, -Math.cos(deg * RAD) * r] }
  function ringSegment (from, to, inner, outer) {
    var a = polar(from, outer)
    var b = polar(to, outer)
    var c = polar(to, inner)
    var d = polar(from, inner)
    return 'M' + a + 'A' + outer + ' ' + outer + ' 0 0 1 ' + b + 'L' + c + 'A' + inner + ' ' + inner + ' 0 0 0 ' + d + 'Z'
  }

  function Panel (props) {
    var h = React.createElement
    var schemaHook = React.useState(null)
    var schema = schemaHook[0]
    var dataHook = React.useState(null)
    var data = dataHook[0]
    var setData = dataHook[1]
    var problemHook = React.useState(null)
    var problem = problemHook[0]
    var setProblem = problemHook[1]
    var messageHook = React.useState(null)
    var message = messageHook[0]
    var setMessage = messageHook[1]
    var workingHook = React.useState(false)
    var working = workingHook[0]
    var setWorking = workingHook[1]
    // Only what the user changed, for example { 'motion.bow': '-Y' }
    var editHook = React.useState({})
    var edits = editHook[0]
    var setEdits = editHook[1]

    React.useEffect(function () {
      var alive = true
      var timer = null
      function update () {
        call('/state').then(function (d) {
          if (!alive) return
          setData(d)
          setProblem(null)
        }, function (e) {
          if (alive) setProblem(e.message)
        }).then(function () { if (alive) timer = setTimeout(update, 1000) })
      }
      call('/schema').then(function (s) { if (alive) schemaHook[1](s) }, function (e) { if (alive) setProblem(e.message) })
      update()
      return function () {
        alive = false
        clearTimeout(timer)
      }
    }, [])

    if (!schema || !data) return h('div', { style: S.root }, problem ? h('div', { style: Object.assign({}, S.notice, S.bad) }, problem) : 'Loading …')

    var live = data.live
    var climate = data.climate
    var calibration = data.calibration
    var calibrating = !!(calibration && calibration.active)
    var options = data.options
    function value (group, key) {
      var name = group + '.' + key
      return name in edits ? edits[name] : options[group][key]
    }
    function edit (name, v) {
      var next = Object.assign({}, edits)
      next[name] = v
      setEdits(next)
    }

    function act (path, done) {
      setWorking(true)
      setMessage(null)
      call(path, true).then(function (d) {
        setData(d)
        if (done) setMessage({ text: done, look: 'good' })
      }, function (e) {
        setMessage({ text: e.message, look: 'bad' })
      }).then(function () { setWorking(false) })
    }

    // The plugin may have stored new calibration values, so start from its current options.
    function save () {
      var next = JSON.parse(JSON.stringify(options))
      for (var name in edits) {
        var path = name.split('.')
        var group = path.length > 1 ? next[path[0]] : next
        var field = path.length > 1 ? schema.properties[path[0]].properties[path[1]] : schema.properties[name]
        var v = edits[name]
        if (field.type === 'number') {
          v = String(v).trim() === '' ? NaN : Number(String(v).replace(',', '.'))
          if (!isFinite(v) || v < field.minimum || v > field.maximum) {
            return setMessage({ text: 'Please check "' + field.title + '".', look: 'bad' })
          }
        }
        group[path[path.length - 1]] = v
      }
      // A new sensor position or correction makes the old GPS result useless.
      if ('motion.bow' in edits || 'motion.up' in edits || 'compass.headingOffset' in edits) next.compass.gpsCorrected = ''
      if (next.motion.bow[1] === next.motion.up[1]) return setMessage({ text: 'The two sensor axes must be different.', look: 'bad' })
      props.save(next)
      setEdits({})
      setMessage({ text: 'Settings saved.', look: 'good' })
    }

    // Building blocks
    function section (title) { return h('h6', { style: S.section }, title) }
    function notice (text, look) { return h('div', { style: Object.assign({}, S.notice, S[look]) }, text) }
    function button (label, onClick, kind, disabled) {
      var off = working || disabled
      return h('button', { type: 'button', disabled: off, onClick: onClick, style: Object.assign({}, S.button, S[kind], off ? S.disabled : null) }, label)
    }
    function svg (label, size, box, children) {
      return h('svg', { viewBox: box, role: 'img', 'aria-label': label, style: { width: size, maxWidth: '100%', height: 'auto', flex: 'none' } }, children)
    }
    function text (key, x, y, content, more) {
      return h('text', Object.assign({ key: key, x: x, y: y, textAnchor: 'middle', dominantBaseline: 'central', fontSize: 12, fill: '#6b7280' }, more), content)
    }

    // Climate
    function stat (label, content, extra) {
      return h('div', { key: label, style: Object.assign({}, S.card, S.stat) },
        h('div', { style: S.big }, content), h('div', { style: S.meta }, label), extra)
    }
    function airQuality () {
      if (climate.airReadyIn === null) return null
      var q = climate.airQuality
      if (q === null) return stat('Air quality', '–', h('div', { style: S.meta }, climate.airReadyIn ? 'ready in ' + climate.airReadyIn + ' min' : 'waiting for the next value'))
      var color = q >= 0.8 ? GREEN : q >= 0.5 ? AMBER : RED
      return stat('Air quality', Math.round(q * 100) + ' %',
        h('div', { style: S.bar }, h('div', { style: { width: q * 100 + '%', height: '100%', background: color } })))
    }
    function climateView () {
      if (!climate) return h('div', { style: S.meta }, options.climate.enabled ? 'No data from the BME680' : 'Switched off')
      return h('div', { style: S.grid },
        stat('Temperature', climate.temperature.toFixed(1) + ' °C'),
        stat('Humidity', climate.humidity + ' %'),
        stat('Pressure', climate.pressure.toFixed(1) + ' hPa'),
        airQuality())
    }

    // Heel and trim, drawn as the boat seen from astern and from starboard
    function tilt (label, angle, turn, hull, words) {
      var known = typeof angle === 'number'
      var level = known && Math.abs(angle) < 0.5
      return h('div', { key: label, style: Object.assign({}, S.card, S.view) },
        svg(label, 200, '-100 -62 200 104', [
          h('g', { key: 'boat', transform: 'rotate(' + (known ? angle * turn : 0) + ')', opacity: known ? 1 : 0.3 },
            h('line', { x1: 0, y1: 0, x2: 0, y2: -56, stroke: '#475569', strokeWidth: 3 }),
            h('path', { d: hull, fill: level ? GREEN : BLUE })),
          h('line', { key: 'water', x1: -96, x2: 96, y1: 14, y2: 14, stroke: '#60a5fa', strokeWidth: 2, strokeDasharray: '6 4' })
        ]),
        h('div', { style: S.big }, known ? Math.abs(angle).toFixed(1) + '°' : '–'),
        h('div', { style: S.meta }, label + (known && Math.abs(angle) >= 0.1 ? ', ' + words[angle > 0 ? 0 : 1] : '')))
    }

    // Seen from above: where the printed sensor axes point with the chosen settings
    function mountingView () {
      var bow = value('motion', 'bow')
      var up = value('motion', 'up')
      if (bow[1] === up[1]) return notice('The two sensor axes must be different.', 'warn')
      var vec = function (name) { return [0, 1, 2].map(function (i) { return 'XYZ'[i] === name[1] ? (name[0] === '-' ? -1 : 1) : 0 }) }
      var b = vec(bow)
      var u = vec(up)
      // starboard = bow x up
      var s = [b[1] * u[2] - b[2] * u[1], b[2] * u[0] - b[0] * u[2], b[0] * u[1] - b[1] * u[0]]
      var colors = [RED, GREEN, BLUE]
      var axes = ['X', 'Y', 'Z'].map(function (name, i) {
        var x = s[i] * 44
        var y = -b[i] * 44
        if (u[i]) {
          return h('g', { key: name, stroke: colors[i], strokeWidth: 2.5, fill: '#fff' },
            h('circle', { r: 8 }),
            u[i] > 0 ? h('circle', { r: 2, fill: colors[i] }) : h('path', { d: 'M-5-5L5 5M5-5L-5 5' }),
            text('t', 18, 16, name, { fill: colors[i], stroke: 'none', fontWeight: 700 }))
        }
        return h('g', { key: name },
          h('line', { x1: 0, y1: 0, x2: x, y2: y, stroke: colors[i], strokeWidth: 3 }),
          h('path', { d: 'M0-7L5 4L-5 4Z', fill: colors[i], transform: 'translate(' + x + ' ' + y + ') rotate(' + Math.atan2(x, -y) / RAD + ')' }),
          text('t', x * 1.35, y * 1.35, name, { fill: colors[i], fontWeight: 700 }))
      })
      var upName = 'XYZ'[[0, 1, 2].filter(function (i) { return u[i] })[0]]
      return h('div', { style: Object.assign({}, S.card, S.split) },
        svg('Sensor axes on the boat, seen from above', 170, '-85 -112 170 215', [
          h('path', { key: 'hull', d: 'M0-92C40-55 52-10 46 78Q0 92-46 78C-52-10-40-55 0-92Z', fill: '#fff', stroke: '#94a3b8', strokeWidth: 2 }),
          h('rect', { key: 'board', x: -17, y: -17, width: 34, height: 34, rx: 4, fill: '#e0e7ff', stroke: '#6366f1' }),
          h('g', { key: 'axes' }, axes),
          text('bow', 0, -103, 'Bow')
        ]),
        h('div', { style: S.side },
          h('p', null, 'This is how the arrows on the sensor board must point when you look down on the boat.'),
          h('p', { style: S.meta }, upName + ' points ' + (up[0] === '+' ? 'up, towards you (dot).' : 'down, away from you (cross).')),
          h('p', { style: S.meta }, 'If the board is mounted differently, change the two sensor axes in the settings below.')))
    }

    // Compass rose. Points and sectors show the magnetic field, turned so that they match the heading.
    function rose () {
      var show = calibration && (calibration.active || calibration.ok)
      var children = []
      for (var i = 0; i < SECTORS; i++) {
        var step = 360 / SECTORS
        children.push(h('path', {
          key: 's' + i,
          d: ringSegment((i - 0.5) * step + 1, (i + 0.5) * step - 1, 104, 118),
          fill: show && calibration.covered[i] ? GREEN : '#e2e8f0'
        }))
      }
      ;['N', 'E', 'S', 'W'].forEach(function (name, i) {
        var p = polar(i * 90, 131)
        children.push(text(name, p[0], p[1], name, { fontSize: 15, fontWeight: 700, fill: name === 'N' ? RED : '#475569' }))
      })
      children.push(h('circle', { key: 'inner', r: 98, fill: '#fff', stroke: LINE }))
      if (show && calibration.points.length) {
        var pts = calibration.points
        var min = function (k) { return Math.min.apply(null, pts.map(function (p) { return p[k] })) }
        var max = function (k) { return Math.max.apply(null, pts.map(function (p) { return p[k] })) }
        // Until the circle is found, just centre the points.
        var centre = calibration.centre || [(min(0) + max(0)) / 2, (min(1) + max(1)) / 2]
        var radius = calibration.radius || 25
        var place = function (p) { return [-(p[1] - centre[1]) / radius * 76, -(p[0] - centre[0]) / radius * 76] }
        if (calibration.radius) children.push(h('circle', { key: 'fit', r: 76, fill: 'none', stroke: GREEN, strokeWidth: 1.5, strokeDasharray: '5 4' }))
        pts.forEach(function (p, i) {
          var q = place(p)
          if (Math.hypot(q[0], q[1]) < 97) children.push(h('circle', { key: 'p' + i, cx: q[0], cy: q[1], r: 2, fill: BLUE, opacity: 0.5 }))
        })
        if (calibrating && calibration.last) {
          var q = place(calibration.last)
          var far = Math.max(1, Math.hypot(q[0], q[1]) / 92)
          children.push(h('circle', { key: 'now', cx: q[0] / far, cy: q[1] / far, r: 7, fill: AMBER, stroke: '#fff', strokeWidth: 2 }))
        }
      }
      if (live && live.heading !== null) {
        children.push(h('g', { key: 'boat', transform: 'rotate(' + live.heading + ')' },
          h('path', { d: 'M0-66C15-40 17-10 14 34Q0 42-14 34C-17-10-15-40 0-66Z', fill: '#334155', opacity: 0.9 }),
          h('path', { d: 'M0-96L7-82L-7-82Z', fill: RED })))
      }
      return svg('Compass', 280, '-142 -142 284 284', children)
    }
    function calibrationText () {
      if (calibrating) {
        var covered = calibration.covered.filter(Boolean).length
        return [
          h('div', { key: 'n', style: S.big }, covered + ' of ' + SECTORS),
          h('div', { key: 'l', style: S.meta }, 'directions covered'),
          h('p', { key: 't', style: { marginTop: 10 } }, covered === SECTORS ? 'All directions are covered. Keep turning until the circle is even enough.'
            : calibration.radius ? 'Keep turning slowly until the ring is completely green.'
              : 'Turn the boat slowly. The circle appears once enough points are measured. The ring can still change at first.'),
          h('div', { key: 'r', style: S.meta }, 'Stops by itself, at the latest in ' + Math.ceil(calibration.remaining / 60) + ' min.'),
          h('div', { key: 'a', style: S.actions }, button('Cancel', function () { act('/calibration/cancel') }, 'secondary'))
        ]
      }
      var known = live.heading !== null
      var stored = options.compass.offset.some(function (v) { return v })
      var deviation = calibration && calibration.ok ? calibration.deviation : null
      return [
        h('div', { key: 'v', style: S.big }, known ? ('00' + Math.round(live.heading) % 360).slice(-3) + '°' : '–'),
        h('div', { key: 'l', style: S.meta }, 'Magnetic heading' + (stored ? '' : ', not calibrated')),
        deviation && h('div', { key: 'd' }, notice(calibration.message + '. ' + (deviation <= 3 ? 'Good result.' : deviation <= 6
          ? 'Usable. A slower circle in calmer water may improve it.' : 'Not good. Move the sensor away from metal, loudspeakers and power cables, then repeat.'), deviation <= 3 ? 'good' : 'warn')),
        calibration && !calibration.ok && h('div', { key: 'f' }, notice(calibration.message + '. The previous values stay in use.', 'warn')),
        h('p', { key: 't', style: { marginTop: 10 } }, 'To calibrate, set the level first. Then motor slowly through a bit more than one full circle in calm water.'),
        stored && gpsText(),
        h('div', { key: 'a', style: S.actions }, button(stored ? 'Calibrate again' : 'Calibrate now', function () { act('/calibration/start') }, 'primary'))
      ]
    }
    function gpsText () {
      if (!data.gps) return null
      var c = options.compass
      var state = {
        'no-gps': 'Waiting for GPS.',
        slow: 'Continues above 3 knots.',
        measuring: 'Measuring. It needs straight stretches in opposite directions within an hour.'
      }[data.gps.state] || ''
      return h('p', { key: 'g', style: { marginTop: 10 } },
        h('strong', null, 'GPS correction: '),
        data.gps.corrected ? c.headingOffset + '°, updated ' + new Date(data.gps.corrected).toLocaleString() + '. ' : 'none found yet. ', state)
    }
    function compassView () {
      if (!live) return h('div', { style: S.meta }, 'No data from the motion sensor')
      if (!live.hasCompass) return notice('Your sensor is an ' + live.model + '. This chip measures heel and trim, but has no compass.', 'info')
      if (!options.compass.enabled) return h('div', { style: S.meta }, 'Switched off')
      return h('div', { style: Object.assign({}, S.card, S.split) }, rose(), h('div', { style: S.side, 'aria-live': 'polite' }, calibrationText()))
    }

    // Settings, built from the plugin's schema
    function field (group, key, f) {
      if (f.type === 'array' || key === 'gpsCorrected') return null
      var name = group ? group + '.' + key : key
      var v = group ? value(group, key) : name in edits ? edits[name] : options[key]
      var common = { name: name, disabled: calibrating }
      var control = f.type === 'boolean'
        ? h('input', Object.assign(common, { type: 'checkbox', style: S.checkbox, checked: v, onChange: function (e) { edit(name, e.target.checked) } }))
        : f.enum
          ? h('select', Object.assign(common, { style: S.input, value: v, onChange: function (e) { edit(name, e.target.value) } }),
            f.enum.map(function (o) { return h('option', { key: o, value: o }, o) }))
          : h('input', Object.assign(common, { style: S.input, value: String(v), inputMode: f.type === 'number' && !(f.minimum >= 0) ? 'text' : f.type === 'number' ? 'decimal' : 'text', onChange: function (e) { edit(name, e.target.value) } }))
      return h('label', { key: name, style: S.row }, h('span', { style: S.label }, f.title), control, f.description && h('span', { style: S.hint }, f.description))
    }
    var groups = Object.keys(schema.properties)

    return h('div', { style: S.root },
      problem && notice(problem, 'bad'),
      // The plugin status itself is shown by the Admin UI, right above this panel.
      !data.enabled && notice('The plugin is disabled. Enable it to see live values.', 'info'),

      section('Climate'),
      climateView(),

      section('Heel and trim'),
      h('div', { style: S.grid },
        tilt('Heel', live && live.roll, 1, 'M-46-8H46Q36 32 0 32T-46-8Z', ['to starboard', 'to port']),
        tilt('Trim', live && live.pitch, -1, 'M-80-8H88Q66 28 30 28H-70Z', ['bow up', 'bow down'])),
      h('div', { style: S.actions }, button('Set level now', function () { act('/level', 'The current position is now level.' + (live.hasCompass && options.compass.offset.some(function (v) { return v }) ? ' Please calibrate the compass again.' : '')) }, 'primary', !live || calibrating)),
      h('div', { style: Object.assign({}, S.meta, { marginTop: 6 }) }, 'Press this while the boat lies level. The boat is green when it is level.'),

      section('Compass'),
      compassView(),

      section('Sensor position'),
      mountingView(),

      groups.map(function (g) {
        var f = schema.properties[g]
        if (f.type !== 'object') return null
        return h('div', { key: g }, section('Settings: ' + f.title), Object.keys(f.properties).map(function (k) { return field(g, k, f.properties[k]) }))
      }),
      section('Settings: connection'),
      groups.map(function (g) { return schema.properties[g].type === 'object' ? null : field(null, g, schema.properties[g]) }),
      h('div', { style: S.actions }, button('Save settings', save, 'primary', calibrating)),
      calibrating && h('div', { style: S.meta }, 'Settings can be changed after the calibration.'),

      // Stays in view, so the answer is visible next to every button.
      h('div', { role: 'status', style: { position: 'fixed', right: 24, bottom: 24, maxWidth: 'calc(100vw - 48px)', zIndex: 1050 } },
        message && h('div', { style: Object.assign({}, S.notice, S[message.look], { display: 'flex', gap: 10, boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)' }) },
          h('span', null, message.text),
          h('button', { type: 'button', 'aria-label': 'Close', onClick: function () { setMessage(null) }, style: { border: 0, background: 'none', color: 'inherit', fontSize: 18, lineHeight: 1, cursor: 'pointer' } }, '×')))
    )
  }

  window.signalk_i2c = {
    init: function (shareScope) {
      shared = shareScope
    },
    get: function (module) {
      if (module !== './PluginConfigurationPanel') return Promise.reject(new Error('Unknown module ' + module))
      var versions = (shared && shared.react) || {}
      var entry = versions[Object.keys(versions)[0]]
      if (!entry) return Promise.reject(new Error('The Admin UI did not provide React'))
      return entry.get().then(function (factory) {
        React = factory()
        return function () { return { default: Panel } }
      })
    }
  }
})()
