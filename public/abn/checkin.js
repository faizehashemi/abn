// Geofenced face check-in (PMS HR style): GPS → inside the radius the front camera opens →
// face-api reads the face (with a blink) → selfie + face numbers + location are posted.
// The server re-checks the distance and compares the face with the registered one; the first
// check-in registers the face.
import { loadFace, openCamera, stopCamera, scanFace, faceFromImage, snapshot, metres } from './face.js'

const form = document.getElementById('checkin-form')
if (form) {
  const fence = { lat: +form.dataset.lat, lng: +form.dataset.lng, radius: +form.dataset.radius, maxAcc: +form.dataset.maxAccuracy }
  const enrolled = form.dataset.enrolled === '1'
  const $ = (id) => document.getElementById(id)
  const status = $('geo-status'), box = $('camera-box'), video = $('cam'), preview = $('preview')
  const msg = $('cam-msg'), start = $('snap'), retake = $('retake'), fileInput = $('photo-file')
  let stream = null, inside = false, busy = false, done = false

  loadFace().catch(() => {}) // start downloading the models straight away

  const setStatus = (text, cls) => { status.textContent = text; status.className = 'geo-status ' + (cls || '') }
  const say = (t) => { msg.textContent = t }

  function onPosition(p) {
    const { latitude, longitude, accuracy } = p.coords
    $('lat').value = latitude; $('lng').value = longitude; $('accuracy').value = Math.round(accuracy)
    const d = Math.round(metres(latitude, longitude, fence.lat, fence.lng))
    if (accuracy > fence.maxAcc) { inside = false; setStatus(`📡 Weak GPS signal (±${Math.round(accuracy)} m). Move near a window or outside…`, 'geo-warn') }
    else if (d <= fence.radius) { inside = true; setStatus(`✓ You are at school — ${d} m from the check-in point (±${Math.round(accuracy)} m).`, 'geo-ok') }
    else { inside = false; setStatus(`✗ You are ${d} m from school. Check-in works within ${fence.radius} m.`, 'geo-bad') }
    start.hidden = !inside || busy || done
  }
  function onGeoError(e) {
    inside = false; start.hidden = true
    setStatus(e.code === 1 ? '✗ Location access is blocked. Allow location for this app/site and reload.' : '✗ Could not get your location. Turn on GPS/Location and reload.', 'geo-bad')
  }
  if (!navigator.geolocation) onGeoError({ code: 0 })
  else navigator.geolocation.watchPosition(onPosition, onGeoError, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 })

  async function submit(photo, descriptors, live) {
    if (!inside) { say('You need to be at school to check in.'); return false }
    say('Saving…')
    const data = new FormData(form)
    data.set('photo', photo, 'selfie.jpg')
    data.set('descriptors', JSON.stringify(descriptors))
    data.set('live', live ? '1' : '0')
    try {
      const res = await fetch(form.action, { method: 'POST', body: data, credentials: 'same-origin' })
      done = true
      location.href = res.url || form.action
      return true
    } catch {
      say('Could not upload. Check your internet connection and try again.')
      return false
    }
  }

  async function liveScan() {
    busy = true; start.hidden = true; retake.hidden = true
    box.hidden = false; preview.hidden = true; video.hidden = false
    try {
      if (!stream) stream = await openCamera(video)
    } catch {
      busy = false
      return useFallback('Live camera is not available here.')
    }
    try {
      const { descriptors } = await scanFace(video, { count: enrolled ? 2 : 3, blink: true, onStatus: say })
      const photo = await snapshot(video)
      preview.src = URL.createObjectURL(photo); preview.hidden = false; video.hidden = true
      if (!(await submit(photo, descriptors, true))) { retake.hidden = false; busy = false }
      else stopCamera(stream)
    } catch (e) {
      say(e.message || 'Face check failed. Try again.')
      retake.hidden = false; busy = false
    }
  }

  function useFallback(reason) {
    box.hidden = true
    say(reason + ' Tap "Take selfie" to use your camera app.')
    start.hidden = !inside
    start.onclick = () => fileInput.click()
    fileInput.onchange = async () => {
      const f = fileInput.files && fileInput.files[0]
      if (!f) return
      const img = new Image()
      img.src = URL.createObjectURL(f)
      await img.decode().catch(() => {})
      say('Reading your face…')
      let descriptors = null
      try { descriptors = await faceFromImage(img) } catch { say('Face check could not load. Check the internet connection and reload.'); return }
      if (!descriptors) { say('No face found in the photo. Take it again, facing the camera in good light.'); return }
      const photo = await snapshot(img)
      box.hidden = false; video.hidden = true; preview.src = URL.createObjectURL(photo); preview.hidden = false
      await submit(photo, descriptors, false)
    }
  }

  start.onclick = liveScan
  retake.onclick = liveScan
  say(enrolled
    ? `At school, tap "Check in with face" — look at the camera and blink once.`
    : `First time: your face will be registered at this check-in. Look straight at the camera in good light and blink once.`)
}
