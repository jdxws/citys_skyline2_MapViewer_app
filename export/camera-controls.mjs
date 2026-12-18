// Smooth 2D/3D desktop camera controls: WASD pan, Q/E rotate (tap + continuous hold), R/F pitch,
// middle-button drag, and compass/pitch HUD. Uses MapLibre easeTo continuously so rapid taps and
// held keys stay GPU-interpolated at native frame rate without per-frame moveend/symbol-placement stalls.

const PAN_SPEED_PX = 680
const ROTATE_SPEED_DEG = 84
const PITCH_SPEED_DEG = 46
const ZOOM_SPEED = 1.7
const BOOST_FACTOR = 1.85

const TAP_BEARING_DEG = 15
const TAP_PITCH_DEG = 8
const TAP_ZOOM_STEP = 0.45
const HOLD_DELAY_MS = 165
const STREAM_INTERVAL_MS = 45
const STREAM_LOOKAHEAD_MS = 135

const PAN_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])
const ROTATE_CODES = new Set(['KeyQ', 'KeyE'])
const PITCH_CODES = new Set(['KeyR', 'KeyF', 'PageUp', 'PageDown'])
const ZOOM_CODES = new Set(['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'])
const ALL_CAMERA_CODES = new Set([...PAN_CODES, ...ROTATE_CODES, ...PITCH_CODES, ...ZOOM_CODES])

const ICON_COMPASS = '<svg class="sk-compass-needle" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><polygon points="12,2.5 15.6,12 12,10.6 8.4,12" fill="#c94735"/><polygon points="12,21.5 15.6,12 12,13.4 8.4,12" fill="#5e766b"/><circle cx="12" cy="12" r="1.45" fill="#fffdf9"/></svg>'
const ICON_PITCH_UP = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 10 8 5.5 12.5 10"/></svg>'
const ICON_PITCH_DOWN = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6 8 10.5 12.5 6"/></svg>'

const easeOutCubic = t => 1 - (1 - t) ** 3
const linear = t => t

const language = () => (typeof document !== 'undefined' ? document.documentElement.lang.split('-')[0] : 'en')
const localized = (zh, en, ko) => ({ zh, en, ko })[language()] ?? en

export function clampPitch(pitch, maxPitch) {
  const limit = Number.isFinite(maxPitch) ? Math.max(0, maxPitch) : 0
  if (!Number.isFinite(pitch)) return 0
  return Math.max(0, Math.min(limit, pitch))
}

export function normalizeBearing(bearing) {
  if (!Number.isFinite(bearing)) return 0
  let v = ((bearing + 180) % 360 + 360) % 360 - 180
  if (v === -180) v = 180
  return v
}

export function isEditableTarget(target, activeElement = null) {
  const check = el => {
    if (!el || typeof el !== 'object') return false
    const tag = String(el.tagName || '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if (el.isContentEditable) return true
    if (typeof el.closest === 'function') {
      if (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], dialog[open]')) return true
    }
    return false
  }
  return check(target) || check(activeElement)
}

export function computeKeyboardStep(pressedCodes, dtSeconds, { maxPitch = 0, shiftKey = false } = {}) {
  const dt = Math.max(0, Math.min(0.25, Number(dtSeconds) || 0))
  if (dt <= 0 || !pressedCodes?.size) {
    return { dx: 0, dy: 0, dBearing: 0, dPitch: 0, dZoom: 0, active: false }
  }
  const boost = shiftKey ? BOOST_FACTOR : 1

  let vx = 0, vy = 0
  if (pressedCodes.has('KeyA') || pressedCodes.has('ArrowLeft')) vx -= 1
  if (pressedCodes.has('KeyD') || pressedCodes.has('ArrowRight')) vx += 1
  if (pressedCodes.has('KeyW') || pressedCodes.has('ArrowUp')) vy -= 1
  if (pressedCodes.has('KeyS') || pressedCodes.has('ArrowDown')) vy += 1
  if (vx !== 0 && vy !== 0) {
    const inv = Math.SQRT1_2
    vx *= inv
    vy *= inv
  }

  let rot = 0
  if (pressedCodes.has('KeyQ')) rot -= 1
  if (pressedCodes.has('KeyE')) rot += 1

  let pitchDir = 0
  if (maxPitch > 0) {
    if (pressedCodes.has('KeyR') || pressedCodes.has('PageUp')) pitchDir += 1
    if (pressedCodes.has('KeyF') || pressedCodes.has('PageDown')) pitchDir -= 1
  }

  let zoomDir = 0
  if (pressedCodes.has('Equal') || pressedCodes.has('NumpadAdd')) zoomDir += 1
  if (pressedCodes.has('Minus') || pressedCodes.has('NumpadSubtract')) zoomDir -= 1

  const dx = vx * PAN_SPEED_PX * boost * dt
  const dy = vy * PAN_SPEED_PX * boost * dt
  const dBearing = rot * ROTATE_SPEED_DEG * boost * dt
  const dPitch = pitchDir * PITCH_SPEED_DEG * boost * dt
  const dZoom = zoomDir * ZOOM_SPEED * boost * dt
  const active = dx !== 0 || dy !== 0 || dBearing !== 0 || dPitch !== 0 || dZoom !== 0
  return { dx, dy, dBearing, dPitch, dZoom, active }
}

export function computeTapDelta(code, { maxPitch = 0, shiftKey = false } = {}) {
  const boost = shiftKey ? BOOST_FACTOR : 1
  if (code === 'KeyQ') return { dBearing: -TAP_BEARING_DEG * boost, dPitch: 0, dZoom: 0 }
  if (code === 'KeyE') return { dBearing: TAP_BEARING_DEG * boost, dPitch: 0, dZoom: 0 }
  if (maxPitch > 0 && (code === 'KeyR' || code === 'PageUp')) return { dBearing: 0, dPitch: TAP_PITCH_DEG * boost, dZoom: 0 }
  if (maxPitch > 0 && (code === 'KeyF' || code === 'PageDown')) return { dBearing: 0, dPitch: -TAP_PITCH_DEG * boost, dZoom: 0 }
  if (code === 'Equal' || code === 'NumpadAdd') return { dBearing: 0, dPitch: 0, dZoom: TAP_ZOOM_STEP * boost }
  if (code === 'Minus' || code === 'NumpadSubtract') return { dBearing: 0, dPitch: 0, dZoom: -TAP_ZOOM_STEP * boost }
  return { dBearing: 0, dPitch: 0, dZoom: 0 }
}

export function installCameraControls(map) {
  if (!map || map.__skylensCameraControls) return map?.__skylensCameraControls ?? null

  // Allow rotation in both 2D and 3D (2D keeps maxPitch=0 so dragRotate only rotates).
  map.dragRotate?.enable?.()
  map.keyboard?.disable?.()

  let mode3D = map.getMaxPitch() > 0
  const pressed = new Map() // code -> keydown timestamp
  let shiftHeld = false
  let streamTimer = 0
  let streaming = false
  let holdPitchDir = 0

  // Accumulated tap targets so rapid taps (Q, Q, Q) chain seamlessly into one uninterrupted easeTo!
  let tapTargetBearing = null
  let tapTargetPitch = null
  let tapTargetZoom = null
  let tapClearTimer = 0

  // --- HUD: Compass + 3D Pitch Tilt Controls ---
  const hud = document.createElement('div')
  hud.id = 'sk-camera-hud'
  hud.className = 'sk-camera-hud'
  hud.setAttribute('role', 'group')

  const pitchGroup = document.createElement('div')
  pitchGroup.className = 'sk-pitch-group'
  pitchGroup.hidden = !mode3D

  const pitchUpBtn = document.createElement('button')
  pitchUpBtn.type = 'button'
  pitchUpBtn.className = 'sk-cam-btn sk-pitch-btn'
  pitchUpBtn.innerHTML = ICON_PITCH_UP

  const pitchReadout = document.createElement('div')
  pitchReadout.className = 'sk-pitch-readout'
  pitchReadout.textContent = '0°'

  const pitchDownBtn = document.createElement('button')
  pitchDownBtn.type = 'button'
  pitchDownBtn.className = 'sk-cam-btn sk-pitch-btn'
  pitchDownBtn.innerHTML = ICON_PITCH_DOWN

  pitchGroup.append(pitchUpBtn, pitchReadout, pitchDownBtn)

  const compassBtn = document.createElement('button')
  compassBtn.type = 'button'
  compassBtn.className = 'sk-cam-btn sk-compass-btn'
  compassBtn.innerHTML = ICON_COMPASS

  hud.append(pitchGroup, compassBtn)
  document.body.append(hud)

  const needle = compassBtn.querySelector('.sk-compass-needle')

  const syncLabels = () => {
    hud.setAttribute('aria-label', localized('地图视角与方向控制', 'Map camera controls', '지도 시점 및 방향 제어'))
    const hint = mode3D
      ? localized(
          '点击回正北方 · 拖动旋转 · 快捷键：WASD 移动，Q/E 点按或长按旋转，R/F 调视角，右键/中键拖动旋转与俯仰',
          'Click to reset north · Drag to rotate · Keys: WASD pan, Q/E tap or hold to rotate, R/F tilt, Right/Middle-drag',
          '클릭하여 북쪽 정렬 · 드래그 회전 · 단축키: WASD 이동, Q/E 회전, R/F 각도, 우/중클릭 드래그'
        )
      : localized(
          '点击回正北方 · 拖动旋转 · 快捷键：WASD 移动，Q/E 点按或长按旋转，右键/中键拖动旋转',
          'Click to reset north · Drag to rotate · Keys: WASD pan, Q/E tap or hold to rotate, Right/Middle-drag',
          '클릭하여 북쪽 정렬 · 드래그 회전 · 단축키: WASD 이동, Q/E 회전, 우/중클릭 드래그'
        )
    compassBtn.title = hint
    compassBtn.setAttribute('aria-label', localized('指南针（点击回正北方）', 'Compass (click to reset north)', '나침반 (클릭하여 북쪽 정렬)'))

    const upText = localized('增加 3D 倾角（R / 长按 / 上下拖动）', 'Tilt up / steeper 3D angle (R / hold / drag)', '3D 기울기 증가 (R / 길게 누르기)')
    const downText = localized('减小 3D 倾角 / 趋近俯视（F / 长按 / 上下拖动）', 'Tilt down / flatter top-down view (F / hold / drag)', '3D 기울기 감소 (F / 길게 누르기)')
    pitchUpBtn.title = upText
    pitchUpBtn.setAttribute('aria-label', upText)
    pitchDownBtn.title = downText
    pitchDownBtn.setAttribute('aria-label', downText)
    pitchReadout.title = localized('上下拖动调节 3D 视角倾角，双击恢复默认 54°', 'Drag vertically to adjust 3D pitch; double-click to reset to 54°', '위아래로 드래그하여 3D 기울기 조절, 더블클릭 시 54° 복원')
  }

  let hudRaf = 0
  let lastNeedleText = ''
  let lastPitchText = ''
  let lastRotated = ''

  const flushHudState = () => {
    hudRaf = 0
    const bearing = map.getBearing()
    const needleTransform = `rotate(${(-bearing).toFixed(2)}deg)`
    if (needle && needleTransform !== lastNeedleText) {
      needle.style.transform = needleTransform
      lastNeedleText = needleTransform
    }
    const rotated = Math.abs(normalizeBearing(bearing)) > 1 ? 'true' : 'false'
    if (rotated !== lastRotated) {
      compassBtn.dataset.rotated = rotated
      lastRotated = rotated
    }
    const pitch = map.getPitch()
    const pitchText = `${Math.round(pitch)}°`
    if (pitchText !== lastPitchText) {
      pitchReadout.textContent = pitchText
      lastPitchText = pitchText
    }
    const maxP = map.getMaxPitch()
    pitchUpBtn.disabled = !mode3D || pitch >= maxP - 0.5
    pitchDownBtn.disabled = !mode3D || pitch <= 0.5
  }

  const scheduleHudState = () => {
    if (!hudRaf) hudRaf = requestAnimationFrame(flushHudState)
  }

  syncLabels()
  flushHudState()
  map.on('rotate', scheduleHudState)
  map.on('pitch', scheduleHudState)
  map.on('moveend', scheduleHudState)
  new MutationObserver(syncLabels).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })

  function resetTapTargets() {
    clearTimeout(tapClearTimer)
    tapClearTimer = 0
    tapTargetBearing = null
    tapTargetPitch = null
    tapTargetZoom = null
  }

  function scheduleTapTargetExpiry(ms) {
    clearTimeout(tapClearTimer)
    tapClearTimer = setTimeout(() => {
      tapTargetBearing = null
      tapTargetPitch = null
      tapTargetZoom = null
      tapClearTimer = 0
    }, ms + 60)
  }

  function hasActiveContinuousInput(now) {
    if (holdPitchDir !== 0) return true
    for (const [code, startedAt] of pressed) {
      if (PAN_CODES.has(code)) return true
      if (now - startedAt >= HOLD_DELAY_MS) return true
    }
    return false
  }

  function stepContinuous() {
    const now = performance.now()
    if (!pressed.size && holdPitchDir === 0) {
      stopStream(true)
      return
    }
    if (!hasActiveContinuousInput(now)) return

    const activeCodes = new Set()
    for (const [code, startedAt] of pressed) {
      if (PAN_CODES.has(code) || now - startedAt >= HOLD_DELAY_MS) {
        activeCodes.add(code)
      }
    }

    const maxPitch = map.getMaxPitch()
    const lookaheadSec = STREAM_LOOKAHEAD_MS / 1000
    const step = computeKeyboardStep(activeCodes, lookaheadSec, { maxPitch, shiftKey: shiftHeld })
    let dPitch = step.dPitch
    if (holdPitchDir !== 0 && maxPitch > 0) {
      dPitch += holdPitchDir * PITCH_SPEED_DEG * lookaheadSec
    }

    if (!step.active && dPitch === 0) return

    resetTapTargets()
    streaming = true
    const opts = {
      duration: STREAM_LOOKAHEAD_MS,
      easing: linear,
      essential: true,
    }
    if (step.dx !== 0 || step.dy !== 0) {
      opts.center = map.getCenter()
      opts.offset = [-step.dx, -step.dy]
    }
    if (step.dBearing !== 0) {
      opts.bearing = map.getBearing() + step.dBearing
    }
    if (dPitch !== 0) {
      opts.pitch = clampPitch(map.getPitch() + dPitch, maxPitch)
    }
    if (step.dZoom !== 0) {
      opts.zoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), map.getZoom() + step.dZoom))
    }
    map.easeTo(opts)
  }

  function ensureStream() {
    if (streamTimer) return
    streamTimer = setInterval(stepContinuous, STREAM_INTERVAL_MS)
  }

  function stopStream(settle) {
    if (streamTimer) {
      clearInterval(streamTimer)
      streamTimer = 0
    }
    if (settle && streaming) {
      streaming = false
      // Gentle short settle stops linear lookahead drift smoothly without an abrupt snap.
      map.easeTo({
        center: map.getCenter(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
        zoom: map.getZoom(),
        duration: 75,
        easing: easeOutCubic,
        essential: true,
      })
    } else {
      streaming = false
    }
  }

  const clearKeys = () => {
    pressed.clear()
    shiftHeld = false
    holdPitchDir = 0
    stopStream(false)
    resetTapTargets()
  }

  window.addEventListener('keydown', event => {
    if (event.key === 'Shift') shiftHeld = true
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
    if (!ALL_CAMERA_CODES.has(event.code)) return
    if (isEditableTarget(event.target, document.activeElement)) return
    if (document.querySelector('dialog[open]')) return
    if (PITCH_CODES.has(event.code) && map.getMaxPitch() <= 0) return

    event.preventDefault()
    shiftHeld = event.shiftKey

    // Ignore OS key-repeat events; our own interval handles continuous holds smoothly.
    if (event.repeat || pressed.has(event.code)) return

    const now = performance.now()
    pressed.set(event.code, now)

    if (PAN_CODES.has(event.code)) {
      stepContinuous()
      ensureStream()
      return
    }

    // Immediate smooth tap response for Q/E (rotate), R/F (pitch), +/- (zoom).
    const maxPitch = map.getMaxPitch()
    const tap = computeTapDelta(event.code, { maxPitch, shiftKey: shiftHeld })
    if (tap.dBearing !== 0 || tap.dPitch !== 0 || tap.dZoom !== 0) {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      const dur = reduced ? 0 : 210
      const opts = { duration: dur, easing: easeOutCubic, essential: true }
      if (tap.dBearing !== 0) {
        tapTargetBearing = (tapTargetBearing ?? map.getBearing()) + tap.dBearing
        opts.bearing = tapTargetBearing
      }
      if (tap.dPitch !== 0) {
        tapTargetPitch = clampPitch((tapTargetPitch ?? map.getPitch()) + tap.dPitch, maxPitch)
        opts.pitch = tapTargetPitch
      }
      if (tap.dZoom !== 0) {
        const baseZ = tapTargetZoom ?? map.getZoom()
        tapTargetZoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), baseZ + tap.dZoom))
        opts.zoom = tapTargetZoom
      }
      scheduleTapTargetExpiry(dur)
      map.easeTo(opts)
    }
    ensureStream()
  })

  window.addEventListener('keyup', event => {
    if (event.key === 'Shift') shiftHeld = false
    if (pressed.delete(event.code) && pressed.size === 0 && holdPitchDir === 0) {
      stopStream(true)
    }
  })

  window.addEventListener('blur', clearKeys)
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearKeys() })

  // --- Middle-mouse-button drag: rotate + pitch (Cities: Skylines II style, easeTo-coalesced) ---
  const canvas = map.getCanvasContainer?.() ?? map.getCanvas?.()
  if (canvas) {
    let midDrag = null
    let midRaf = 0
    let midPending = null

    const flushMidDrag = () => {
      midRaf = 0
      if (!midPending) return
      const next = midPending
      midPending = null
      map.easeTo({ ...next, duration: 40, easing: linear, essential: true })
    }

    canvas.addEventListener('mousedown', event => {
      if (event.button !== 1) return
      event.preventDefault()
      resetTapTargets()
      map.stop()
      midDrag = { x: event.clientX, y: event.clientY, bearing: map.getBearing(), pitch: map.getPitch() }
      canvas.style.cursor = 'grabbing'
    })
    window.addEventListener('mousemove', event => {
      if (!midDrag) return
      const dx = event.clientX - midDrag.x
      const dy = event.clientY - midDrag.y
      const next = { bearing: midDrag.bearing + dx * 0.35 }
      const maxP = map.getMaxPitch()
      if (maxP > 0) {
        next.pitch = clampPitch(midDrag.pitch - dy * 0.32, maxP)
      }
      midPending = next
      if (!midRaf) midRaf = requestAnimationFrame(flushMidDrag)
    })
    const endMidDrag = () => {
      if (!midDrag) return
      midDrag = null
      if (midRaf) { cancelAnimationFrame(midRaf); midRaf = 0 }
      if (midPending) {
        const finalState = midPending
        midPending = null
        map.easeTo({ ...finalState, duration: 50, easing: easeOutCubic, essential: true })
      }
      canvas.style.cursor = ''
    }
    window.addEventListener('mouseup', endMidDrag)
    window.addEventListener('blur', endMidDrag)
  }

  // --- Compass: Click to reset North, Horizontal Drag to Rotate ---
  let compassDrag = null
  compassBtn.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    compassBtn.setPointerCapture?.(event.pointerId)
    resetTapTargets()
    compassDrag = { id: event.pointerId, startX: event.clientX, startBearing: map.getBearing(), moved: false }
  })
  compassBtn.addEventListener('pointermove', event => {
    if (!compassDrag || event.pointerId !== compassDrag.id) return
    const dx = event.clientX - compassDrag.startX
    if (Math.abs(dx) > 4) compassDrag.moved = true
    if (compassDrag.moved) {
      map.easeTo({ bearing: compassDrag.startBearing + dx * 0.55, duration: 40, easing: linear, essential: true })
    }
  })
  const finishCompass = event => {
    if (!compassDrag || event.pointerId !== compassDrag.id) return
    const wasDrag = compassDrag.moved
    compassDrag = null
    if (!wasDrag) {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      map.easeTo({ bearing: 0, duration: reduced ? 0 : 340, easing: easeOutCubic, essential: true })
    }
  }
  compassBtn.addEventListener('pointerup', finishCompass)
  compassBtn.addEventListener('pointercancel', finishCompass)

  // --- Pitch Buttons: Click (+/-10°) or Press-and-Hold Continuous Tilt ---
  function bindPitchButton(btn, dir) {
    let holdTimer = 0
    let held = false
    const stop = () => {
      clearTimeout(holdTimer)
      holdTimer = 0
      if (holdPitchDir === dir) holdPitchDir = 0
      if (pressed.size === 0 && holdPitchDir === 0) stopStream(true)
    }
    btn.addEventListener('pointerdown', event => {
      if (event.button !== 0 || btn.disabled) return
      held = false
      resetTapTargets()
      btn.setPointerCapture?.(event.pointerId)
      holdTimer = setTimeout(() => {
        held = true
        holdPitchDir = dir
        stepContinuous()
        ensureStream()
      }, 200)
    })
    btn.addEventListener('pointerup', () => {
      const wasHeld = held
      stop()
      if (!wasHeld && mode3D) {
        const next = clampPitch(map.getPitch() + dir * 10, map.getMaxPitch())
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
        map.easeTo({ pitch: next, duration: reduced ? 0 : 220, easing: easeOutCubic, essential: true })
      }
    })
    btn.addEventListener('pointercancel', stop)
    btn.addEventListener('lostpointercapture', stop)
  }
  bindPitchButton(pitchUpBtn, +1)
  bindPitchButton(pitchDownBtn, -1)

  // --- Pitch Readout: Vertical Drag to Scrub Pitch, Double-Click to Reset to 54° ---
  let pitchDrag = null
  pitchReadout.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !mode3D) return
    pitchReadout.setPointerCapture?.(event.pointerId)
    resetTapTargets()
    pitchDrag = { id: event.pointerId, startY: event.clientY, startPitch: map.getPitch() }
  })
  pitchReadout.addEventListener('pointermove', event => {
    if (!pitchDrag || event.pointerId !== pitchDrag.id) return
    const dy = event.clientY - pitchDrag.startY
    map.easeTo({ pitch: clampPitch(pitchDrag.startPitch - dy * 0.45, map.getMaxPitch()), duration: 40, easing: linear, essential: true })
  })
  const finishPitchDrag = event => {
    if (pitchDrag && event.pointerId === pitchDrag.id) pitchDrag = null
  }
  pitchReadout.addEventListener('pointerup', finishPitchDrag)
  pitchReadout.addEventListener('pointercancel', finishPitchDrag)
  pitchReadout.addEventListener('dblclick', () => {
    if (!mode3D) return
    const target = clampPitch(54, map.getMaxPitch())
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    map.easeTo({ pitch: target, duration: reduced ? 0 : 280, easing: easeOutCubic, essential: true })
  })

  const api = {
    set3DMode(enabled) {
      mode3D = Boolean(enabled)
      pitchGroup.hidden = !mode3D
      if (!mode3D) {
        holdPitchDir = 0
        tapTargetPitch = null
      }
      syncLabels()
      flushHudState()
    },
    destroy() {
      clearKeys()
      if (hudRaf) cancelAnimationFrame(hudRaf)
      hud.remove()
    },
  }
  map.__skylensCameraControls = api
  return api
}
