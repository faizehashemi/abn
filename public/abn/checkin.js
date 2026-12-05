// Geofenced check-in: watch GPS, show the distance to school, and unlock the
// "Check in" button inside the radius. The server re-checks the distance.
(function () {
  const form = document.getElementById('checkin-form')
  if (!form) return
  const fence = { lat: +form.dataset.lat, lng: +form.dataset.lng, radius: +form.dataset.radius, maxAcc: +form.dataset.maxAccuracy }
  const $ = (id) => document.getElementById(id)
  const status = $('geo-status'), send = $('send')

  function metres(lat1, lng1, lat2, lng2) {
    const R = 6371000, r = (d) => (d * Math.PI) / 180
    const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(a))
  }
  const setStatus = (text, cls) => { status.textContent = text; status.className = 'geo-status ' + (cls || '') }

  function onPosition(p) {
    const { latitude, longitude, accuracy } = p.coords
    $('lat').value = latitude; $('lng').value = longitude; $('accuracy').value = Math.round(accuracy)
    const d = Math.round(metres(latitude, longitude, fence.lat, fence.lng))
    let inside = false
    if (accuracy > fence.maxAcc) setStatus(`📡 Weak GPS signal (±${Math.round(accuracy)} m). Move near a window or outside…`, 'geo-warn')
    else if (d <= fence.radius) { inside = true; setStatus(`✓ You are at school — ${d} m from the check-in point.`, 'geo-ok') }
    else setStatus(`✗ You are ${d} m from school. Check-in works within ${fence.radius} m.`, 'geo-bad')
    send.disabled = !inside
  }
  function onGeoError(e) {
    send.disabled = true
    setStatus(e.code === 1 ? '✗ Location access is blocked. Allow location for this app/site and reload.' : '✗ Could not get your location. Turn on GPS/Location and reload.', 'geo-bad')
  }
  if (!navigator.geolocation) onGeoError({ code: 0 })
  else navigator.geolocation.watchPosition(onPosition, onGeoError, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 })
  form.addEventListener('submit', () => { send.disabled = true; send.textContent = 'Checking in…' })
})()
