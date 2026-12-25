const el = id => document.getElementById(id)
const state = el('state'), delay = el('delay'), level = el('level')
const behind = el('behind'), ahead = el('ahead')
const live = el('live'), synch = el('synch'), play = el('play')
const share = el('share')
// Only share the hosted player. Don't include local paths, query strings or a listener's settings.
if (share && location.protocol === 'https:' && location.origin === new URL(document.querySelector('meta[property="og:image"]').content).origin) {
  const url = new URL(location.pathname, location.origin).href
  const label = share.querySelector('span')
  const action = navigator.share ? 'Share' : 'Copy link'
  let resetLabel
  share.hidden = false
  label.textContent = action
  share.onclick = async () => {
    if (navigator.share) {
      try {
        await navigator.share({title: document.title, url})
        return
      } catch (err) {
        if (err.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      clearTimeout(resetLabel)
      label.textContent = 'Link copied'
      resetLabel = setTimeout(() => { label.textContent = action }, 2400)
    } catch {
      window.prompt('Copy this link to Packers Radio', url)
    }
  }
}
const key = 'packers-radio.wcmp.'
function load(name, fallback, min, max) {
  try {
    const text = localStorage.getItem(key + name), n = Number(text)
    if (text !== null && Number.isFinite(n) && n >= min && n <= max) return n
  } catch {}
  return fallback
}
function save(name, value) {
  try { localStorage.setItem(key + name, String(value)) } catch {}
}
function track(input) {
  input.style.setProperty('--pos', (100 * input.valueAsNumber / Number(input.max)) + '%')
}
const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const Player = appleMobile && window.Audio ? PhoneRadio : Radio
if (Player === PhoneRadio) {
  // Some iPhones allow only system volume changes.
  const probe = new Audio()
  probe.volume = .5
  if (probe.volume !== .5) level.parentElement.textContent = 'Use the volume buttons on your device.'
}
const radio = new Player(message => {
  if (state.textContent !== message) state.textContent = message
  state.toggleAttribute('data-live', message === 'LIVE')
  const label = radio.playing ? 'Stop' : 'Play'
  if (play.lastElementChild.textContent === label) return
  play.lastElementChild.textContent = label
  el('shape').setAttribute('d', radio.playing ? 'M3 3H17V17H3Z' : 'M4 2 18 10 4 18Z')
})
let saved = load('synch', 20, .5, 120)
function select(seconds) {
  delay.value = seconds
  const n = delay.valueAsNumber
  radio.setDelay(n)
  if (n > 0) { saved = n; save('synch', n) }
  track(delay)
  delay.setAttribute('aria-valuetext', n + ' seconds')
  el('seconds').textContent = n.toFixed(1) + ' s'
  live.setAttribute('aria-pressed', String(n === 0))
  synch.setAttribute('aria-pressed', String(n > 0))
  synch.title = 'Return to ' + saved.toFixed(1) + ' seconds of TV delay'
  behind.disabled = n === 0
  ahead.disabled = n === 120
}
function volume() {
  radio.setVolume(level.valueAsNumber / 100)
  level.setAttribute('aria-valuetext', level.value + '%')
  track(level)
}
level.value = load('volume', 55, 0, 100)
volume()
level.oninput = () => { volume(); save('volume', level.value) }
delay.oninput = () => select(delay.valueAsNumber)
play.onclick = () => radio.playing ? radio.stop() : radio.play()
live.onclick = () => { select(0); radio.play() }
synch.onclick = () => { select(saved); radio.play() }
select(load('synch', 0, 0, 120))

function nudge(button, step) {
  const advance = () => { if (!button.disabled) select(radio.delay + step) }
  let wait, repeat, held = false
  function finish() { clearTimeout(wait); clearInterval(repeat) }
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    finish()
    button.setPointerCapture(event.pointerId)
    held = false
    wait = setTimeout(() => {
      held = true
      advance()
      if (!button.disabled) repeat = setInterval(() => {
        if (button.disabled) finish()
        else advance()
      }, 140)
    }, 490)
  })
  button.addEventListener('click', event => { if (!held || event.detail === 0) advance(); held = false })
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name, finish)
  button.oncontextmenu = event => event.preventDefault()
  window.addEventListener('blur', finish)
  document.addEventListener('visibilitychange', finish)
}
nudge(behind, -.5)
nudge(ahead, .5)
window.addEventListener('pagehide', () => radio.stop())
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !radio.playing || !radio.ctx || radio.ctx.state === 'running') return
  radio.ctx.resume().catch(() => radio.stop('Tap Play to resume'))
})
