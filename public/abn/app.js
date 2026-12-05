// Small progressive enhancements. Every page works without JavaScript.
document.addEventListener('DOMContentLoaded', () => {
  // Confirmation prompts on destructive forms: <form data-confirm="…">
  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (e) => {
      if (!confirm(form.dataset.confirm)) e.preventDefault()
    })
  })

  // Attendance: "All Present / All Absent / Clear"
  document.querySelectorAll('[data-mark-all]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const value = btn.dataset.markAll
      const form = btn.closest('form')
      form.querySelectorAll(`input[type=radio][value="${value}"]`).forEach((r) => { r.checked = true })
    })
  })

  // Announcement pop-up: open as a true modal when supported.
  const modal = document.getElementById('announcement-modal')
  if (modal && typeof modal.showModal === 'function') {
    modal.removeAttribute('open')
    modal.showModal()
    modal.addEventListener('cancel', (e) => e.preventDefault()) // must acknowledge
  }

  // Profile photo: shrink to max 480px JPEG in the browser before upload,
  // so a 5 MB phone photo becomes ~50 KB (photos are stored in the database).
  document.querySelectorAll('input[type=file][name=photo]').forEach((input) => {
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0]
      if (!file || !file.type.startsWith('image/') || typeof DataTransfer === 'undefined') return
      try {
        const img = await new Promise((resolve, reject) => {
          const i = new Image()
          i.onload = () => resolve(i)
          i.onerror = reject
          i.src = URL.createObjectURL(file)
        })
        const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(img.naturalWidth * scale)
        canvas.height = Math.round(img.naturalHeight * scale)
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
        if (!blob) return
        const dt = new DataTransfer()
        dt.items.add(new File([blob], 'photo.jpg', { type: 'image/jpeg' }))
        input.files = dt.files
        const preview = input.closest('.photo-row') && input.closest('.photo-row').querySelector('.avatar')
        if (preview && preview.tagName === 'IMG') preview.src = URL.createObjectURL(blob)
      } catch (e) { /* keep the original file; the server will validate it */ }
    })
  })

  // Close the mobile menu after choosing a link.
  const toggle = document.getElementById('nav-toggle')
  document.querySelectorAll('.sidenav a').forEach((a) => a.addEventListener('click', () => { if (toggle) toggle.checked = false }))
})

// ---------- browser notifications (web push) ----------
// The page asks to allow notifications; "Remind me later" asks again in 3 hours, so someone who
// has not allowed them is reminded several times a day. Once allowed, this device is subscribed.
;(function () {
  const keyMeta = document.querySelector('meta[name="push-key"]')
  const manifest = document.querySelector('link[rel="manifest"]')
  if (!keyMeta || !manifest) return
  const base = manifest.getAttribute('href').replace(/manifest\.webmanifest$/, '') // "/abn/"
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const ask = document.getElementById('notify-ask')
  const panel = document.getElementById('notify-panel')
  const SNOOZE = 'abn-notify-snooze', SYNC = 'abn-notify-sync'
  const store = {
    get(k) { try { return localStorage.getItem(k) } catch { return null } },
    set(k, v) { try { localStorage.setItem(k, v) } catch { /* private mode */ } },
  }
  const key = () => {
    const s = keyMeta.content.replace(/-/g, '+').replace(/_/g, '/')
    return Uint8Array.from(atob(s + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))
  }

  async function registration() {
    return navigator.serviceWorker.register(base + 'sw.js', { scope: base })
  }
  async function save(sub) {
    await fetch(base + 'notifications/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub), credentials: 'same-origin' })
    store.set(SYNC, sub.endpoint + '|' + new Date().toISOString().slice(0, 10))
  }
  async function subscribe() {
    const reg = await registration()
    await navigator.serviceWorker.ready
    let sub = await reg.pushManager.getSubscription()
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key() })
    await save(sub.toJSON())
    return sub
  }
  async function turnOn() {
    const p = await Notification.requestPermission()
    if (p !== 'granted') { render(); return false }
    try { await subscribe(); render(); return true } catch (e) { render('Could not turn on: ' + (e && e.message ? e.message : 'try again')); return false }
  }

  function showAsk() {
    if (!ask || store.get(SNOOZE) > String(Date.now())) return
    if (document.getElementById('announcement-modal')) return // one pop-up at a time: ask on the next page
    const text = document.getElementById('notify-ask-text')
    const allow = document.getElementById('notify-allow')
    if (Notification.permission === 'denied') {
      text.textContent = 'Notifications are blocked for this site. Tap the lock / ⓘ icon next to the address, open Site settings → Notifications → Allow, then reload.'
      allow.hidden = true
    }
    allow.onclick = async () => { allow.disabled = true; await turnOn(); ask.close() }
    document.getElementById('notify-later').onclick = () => { store.set(SNOOZE, String(Date.now() + 3 * 3600 * 1000)); ask.close() }
    if (typeof ask.showModal === 'function') ask.showModal(); else ask.setAttribute('open', '')
  }

  async function render(err) {
    if (!panel) return
    panel.hidden = false
    const state = document.getElementById('notify-state'), on = document.getElementById('notify-on'), test = document.getElementById('notify-test')
    on.onclick = turnOn
    if (!supported) { state.textContent = 'This browser cannot show pop-up notifications. On iPhone, add the portal to your Home Screen first; in the Android app, open the portal in Chrome. Messages still appear here.'; on.hidden = true; test.hidden = true; return }
    let sub = null
    try { const reg = await navigator.serviceWorker.getRegistration(base); sub = reg && (await reg.pushManager.getSubscription()) } catch { sub = null }
    if (Notification.permission === 'granted' && sub) { state.textContent = err || 'On ✓ — you will get pop-ups on this device.'; on.hidden = true; test.hidden = false }
    else if (Notification.permission === 'denied') { state.textContent = 'Blocked in this browser. Allow notifications for this site in the browser’s site settings, then reload.'; on.hidden = true; test.hidden = true }
    else { state.textContent = err || 'Off on this device.'; on.hidden = false; test.hidden = true }
  }

  if (!supported) { render(); return }
  ;(async () => {
    if (Notification.permission === 'granted') {
      // Keep this device's subscription saved (once a day, or when it changed).
      try {
        const reg = await registration()
        const sub = await reg.pushManager.getSubscription()
        if (!sub) await subscribe()
        else if (store.get(SYNC) !== sub.endpoint + '|' + new Date().toISOString().slice(0, 10)) await save(sub.toJSON())
      } catch { /* try again on the next page */ }
    } else showAsk()
    render()
  })()
})()
