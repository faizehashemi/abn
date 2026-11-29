// Face scanning, after PMS HR: face-api (vladmandic) runs in the phone and turns a face into
// 128 numbers (a "descriptor"); the server compares them with the registered face and decides.
//  · models load from jsDelivr in the background as soon as the page opens
//  · only the middle of the picture (the oval) is searched, brightened when dark
//  · liveness: the person blinks once (measured against their own open-eye size)
export const FACE = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13'
let fa = null, loading = null

export function loadFace() {
  if (fa) return Promise.resolve(fa)
  if (!loading) loading = (async () => {
    const m = await import(`${FACE}/dist/face-api.esm.js`)
    for (const n of ['tinyFaceDetector', 'faceLandmark68Net', 'faceRecognitionNet']) await m.nets[n].loadFromUri(`${FACE}/model/`)
    try { // warm-up so the first real scan is quick
      const c = document.createElement('canvas'); c.width = c.height = 160; c.getContext('2d').fillRect(0, 0, 160, 160)
      await m.detectSingleFace(c, new m.TinyFaceDetectorOptions({ inputSize: 160 })).withFaceLandmarks().withFaceDescriptor()
    } catch { /* fine */ }
    fa = m
    return m
  })().catch((e) => { loading = null; throw e })
  return loading
}

export async function openCamera(video) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('camera')
  const tries = [
    { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
    { video: { facingMode: 'user' }, audio: false },
    { video: true, audio: false },
  ]
  let s = null, err = null
  for (const t of tries) { try { s = await navigator.mediaDevices.getUserMedia(t); break } catch (e) { err = e; if (e && e.name === 'NotAllowedError') break } }
  if (!s) throw err || new Error('camera')
  video.setAttribute('playsinline', ''); video.muted = true; video.srcObject = s
  await video.play().catch(() => {})
  if (!video.videoWidth) await new Promise((r) => { video.onloadedmetadata = r; setTimeout(r, 3000) })
  return s
}
export const stopCamera = (s) => s && s.getTracks().forEach((t) => t.stop())

const S = 320
function framer(src) {
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true })
  const sm = document.createElement('canvas'), sx = sm.getContext('2d', { willReadFrequently: true })
  cv.width = cv.height = S; sm.width = sm.height = 24
  let luma = 128
  return () => {
    const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight
    if (!w || !h) return null
    const side = Math.round(Math.min(w, h) * 0.9), x = Math.round((w - side) / 2), y = Math.max(0, Math.round((h - side) / 2))
    sx.drawImage(src, x, y, side, side, 0, 0, 24, 24)
    const d = sx.getImageData(0, 0, 24, 24).data
    let L = 0
    for (let i = 0; i < d.length; i += 4) L += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    luma = luma * 0.6 + (L / (d.length / 4)) * 0.4
    const gain = luma < 35 ? 2.4 : luma < 60 ? 1.8 : luma < 90 ? 1.35 : 1
    ctx.filter = gain > 1 ? `brightness(${gain}) contrast(1.15)` : 'none'
    ctx.drawImage(src, x, y, side, side, 0, 0, S, S)
    ctx.filter = 'none'
    return { canvas: cv, luma }
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const ear1 = (e) => (dist(e[1], e[5]) + dist(e[2], e[4])) / (2 * dist(e[0], e[3]) || 1)
const ear = (lm) => (ear1(lm.getLeftEye()) + ear1(lm.getRightEye())) / 2

function placement(box) {
  if (!box) return 'none'
  const w = box.width / S, cx = (box.x + box.width / 2) / S, cy = (box.y + box.height / 2) / S
  if (w < 0.28) return 'far'
  if (w > 0.85) return 'near'
  if (cx < 0.3 || cx > 0.7 || cy < 0.28 || cy > 0.74) return 'centre'
  return 'ok'
}
const HINT = {
  none: 'Looking for your face… hold the phone at eye level, in good light.',
  far: 'Come a little closer.', near: 'Move a little further away.', centre: 'Keep your face inside the circle.',
}

/**
 * Scan the live camera until a face is steady and (if `blink`) the person has blinked; returns
 * { descriptors: number[][] } with `count` descriptors from different frames. onStatus(text) guides.
 * Rejects after `timeoutMs`.
 */
export function scanFace(video, { count = 2, blink = true, onStatus = () => {}, timeoutMs = 45000 } = {}) {
  return new Promise(async (resolve, reject) => {
    let m
    try { onStatus('Loading face check…'); m = await loadFace() } catch (e) { return reject(new Error('Face check could not load. Check the internet connection and reload.')) }
    const frame = framer(video), out = []
    let base = 0, n = 0, closed = false, blinked = !blink, missed = 0, stop = false
    const t0 = Date.now()
    const timer = setTimeout(() => { stop = true; reject(new Error(blinked ? 'Could not get a clear look at your face. More light, look straight at the camera and try again.' : 'Blink not seen. Look at the camera and blink slowly, then try again.')) }, timeoutMs)
    while (!stop) {
      const f = frame()
      if (!f) { await new Promise((r) => setTimeout(r, 80)); continue }
      const opt = new m.TinyFaceDetectorOptions({ inputSize: missed > 25 ? 320 : 224, scoreThreshold: missed > 12 ? 0.32 : 0.45 })
      let r = null
      try { r = await m.detectSingleFace(f.canvas, opt).withFaceLandmarks().withFaceDescriptor() } catch { r = null }
      if (stop) break
      missed = r ? 0 : missed + 1
      const place = placement(r && r.detection.box)
      if (place !== 'ok') { onStatus(f.luma < 40 && place === 'none' ? 'Too dark — face a light or a window.' : HINT[place]); await new Promise((x) => setTimeout(x, 30)); continue }
      if (!blinked) {
        const e = ear(r.landmarks)
        if (!closed) { base = n < 4 ? (base * n + e) / (n + 1) : base * 0.85 + e * 0.15; n++ }
        if (n >= 4 && !closed && e < base * 0.74) closed = true
        else if (closed && e > base * 0.86) { closed = false; blinked = true }
        onStatus(closed ? 'Now open your eyes…' : 'Good — now blink slowly once.')
        if (!blinked) continue
      }
      out.push(Array.from(r.descriptor))
      if (out.length >= count) {
        clearTimeout(timer); stop = true
        onStatus('Face captured ✓')
        return resolve({ descriptors: out.map((d) => d.map((x) => Math.round(x * 1e4) / 1e4)), ms: Date.now() - t0 })
      }
      onStatus('Hold still…')
    }
  })
}

/** One descriptor from a still photo (camera-app fallback). null when no face is found. */
export async function faceFromImage(img) {
  const m = await loadFace()
  const f = framer(img)()
  let r = null
  try { r = await m.detectSingleFace(f.canvas, new m.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.35 })).withFaceLandmarks().withFaceDescriptor() } catch { r = null }
  if (!r) { try { r = await m.detectSingleFace(img, new m.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 })).withFaceLandmarks().withFaceDescriptor() } catch { r = null } }
  return r ? [Array.from(r.descriptor).map((x) => Math.round(x * 1e4) / 1e4)] : null
}

/** A small JPEG of the camera picture (≤ 480 px). */
export function snapshot(src, max = 480) {
  const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas')
  c.width = Math.round(w * k); c.height = Math.round(h * k)
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height)
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.75))
}

export function metres(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = (d) => (d * Math.PI) / 180
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
