// Sign in with your face: camera → face (with a blink) → server finds who it is.
// If location is allowed and the phone is at school, the server also checks the teacher in.
import { loadFace, openCamera, stopCamera, scanFace, snapshot, metres } from './face.js'

const form = document.getElementById('face-login')
if (form) {
  const $ = (id) => document.getElementById(id)
  const video = $('cam'), msg = $('face-msg'), geo = $('geo-msg'), retry = $('retry')
  const fence = { lat: +form.dataset.lat, lng: +form.dataset.lng, radius: +form.dataset.radius }
  let stream = null, pos = null
  const say = (t, cls) => { msg.textContent = t; msg.className = 'geo-status ' + (cls || '') }

  loadFace().catch(() => {})
  if (navigator.geolocation) {
    navigator.geolocation.watchPosition((p) => {
      pos = p.coords
      const d = Math.round(metres(pos.latitude, pos.longitude, fence.lat, fence.lng))
      geo.textContent = d <= fence.radius ? `📍 At school (${d} m) — you will be checked in too.` : `📍 ${d} m from school — signing in only, no check-in.`
    }, () => { geo.textContent = 'Location not available — signing in only, no check-in.' }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 })
  }

  async function run() {
    retry.hidden = true
    try {
      if (!stream) stream = await openCamera(video)
    } catch {
      say('The camera is not available. Allow camera access, or log in with your password.', 'geo-bad')
      retry.hidden = false
      return
    }
    try {
      const { descriptors } = await scanFace(video, { count: 2, blink: true, onStatus: (t) => say(t) })
      say('Checking who you are…')
      const data = new FormData()
      data.set('descriptors', JSON.stringify(descriptors))
      if (pos) {
        data.set('lat', pos.latitude); data.set('lng', pos.longitude); data.set('accuracy', Math.round(pos.accuracy))
        data.set('photo', await snapshot(video), 'selfie.jpg')
      }
      const res = await fetch(form.action, { method: 'POST', body: data, credentials: 'same-origin' })
      const out = await res.json().catch(() => ({ ok: false, error: 'Something went wrong. Try again.' }))
      if (!out.ok) { say(out.error, 'geo-bad'); retry.hidden = false; return }
      say(`✓ Salaam ${out.name}`, 'geo-ok')
      stopCamera(stream)
      location.href = $('next').href
    } catch (e) {
      say(e.message || 'Face check failed. Try again.', 'geo-bad')
      retry.hidden = false
    }
  }
  retry.onclick = run
  run()
}
