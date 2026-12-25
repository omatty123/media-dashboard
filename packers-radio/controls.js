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
const stations = el('station')
// Match the Mac player's sound test ratings. A failed connection overrides
// the test until that station plays again. Only open the requested feed.
const quality = {WCMP:'Fair', WSAU:'Poor', WFON:'Fair', WQTC:'Good', WRLS:'Fair', WIMI:'Good'}
const marks = {Good:'🟢', Fair:'🟡', Poor:'🔴'}
const failed = new Set()
for (const name of Object.keys(feeds)) stations.add(new Option(name,name))
function renderStation() {
  for (const option of stations.options) {
    const name=option.value, rating=failed.has(name)?'Poor':quality[name]
    const title=name+' · '+feeds[name].dial
    option.text=marks[rating]+' '+title+' · '+rating
    if(name!==stations.value)continue
    el('tuned').textContent=title
    el('grade').textContent=rating
    el('dot').dataset.grade=rating
  }
}
try {
  const last = localStorage.getItem('packers-radio.station')
  if (Object.hasOwn(feeds, last)) stations.value = last
} catch {}
renderStation()
function setting(name) {
  // Preserve the original WCMP preset and share the existing volume across stations.
  const scope = name === 'volume' ? 'wcmp' : stations.value.toLowerCase()
  return 'packers-radio.' + scope + '.' + name
}
function load(name, fallback, min, max) {
  try {
    const text = localStorage.getItem(setting(name)), n = Number(text)
    if (text !== null && Number.isFinite(n) && n >= min && n <= max) return n
  } catch {}
  return fallback
}
function save(name, value) {
  try { localStorage.setItem(setting(name), String(value)) } catch {}
}
function track(input) {
  input.style.setProperty('--pos', (100 * input.valueAsNumber / Number(input.max)) + '%')
}
const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
if (appleMobile && window.Audio) {
  // Some iPhones allow only system volume changes.
  const probe = new Audio()
  probe.volume = .5
  if (probe.volume !== .5) {
    el('device').hidden=false
    level.closest('.volume').classList.add('system')
  }
}
function showPlayback(message) {
  if (state.textContent !== message) {
    state.textContent = message
    const name=stations.value
    if (/disconnected|unavailable|couldn’t play|reconnecting/i.test(message)) {
      failed.add(name)
      renderStation()
    } else if ((message==='LIVE'||message==='Playing on delay') && failed.delete(name)) renderStation()
  }
  state.toggleAttribute('data-live', message === 'LIVE')
  const label = radio.playing ? 'Stop' : 'Play'
  if (play.lastElementChild.textContent === label) return
  play.lastElementChild.textContent = label
  el('shape').setAttribute('d', radio.playing ? 'M3 3H17V17H3Z' : 'M4 2 18 10 4 18Z')
}
// WSAU closes a fetch connection after the initial data. The native
// media player keeps the same stream running and can seek within it.
const native = new PhoneRadio(showPlayback)
const decoded = new Radio(showPlayback)
function playerFor(station) {
  const player = window.Audio && (appleMobile || station === 'WSAU') ? native : decoded
  el('meters').hidden=player===native
  player.station = station
  return player
}
let radio = playerFor(stations.value)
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
stations.onchange = () => {
  if (radio.station === stations.value) return
  const resume = radio.playing
  const isLive = radio.delay === 0
  radio.stop('Ready')
  renderStation()
  radio = playerFor(stations.value)
  volume()
  try { localStorage.setItem('packers-radio.station', radio.station) } catch {}
  saved = load('synch', 20, .5, 120)
  select(isLive ? 0 : saved)
  if (resume) radio.play()
}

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


// Read only the decoded samples at the current playback position. Leave native
// media elements alone so iPhones can keep playing in the background.
const meters=el('meters').querySelectorAll('i')
function showLevel(bar, amplitude) {
  const n=Math.max(0,Math.min(17,Math.ceil(17+20*Math.log10(amplitude)/3)))
  const value=(100*n/17)+'%'
  if(bar.style.getPropertyValue('--lit')!==value)bar.style.setProperty('--lit',value)
}
function levels(){
  if(document.hidden || el('meters').hidden)return
  let avg=0, peak=0
  if (radio.playing && radio.origin!==null && radio.ctx?.state==='running') {
    const position=radio.ctx.currentTime-radio.origin-radio.delay
    const block=radio.blocks.find(x=>x.at<=position && position<x.at+x.buffer.duration)
    if(block){
      const samples=block.buffer.getChannelData(0)
      const start=Math.max(0,Math.floor((position-block.at)*block.buffer.sampleRate))
      const end=Math.min(samples.length,start+3500)
      for(let i=start;i<end;i++){
        avg+=samples[i]*samples[i]
        peak=Math.max(peak,Math.abs(samples[i]))
      }
      avg=Math.sqrt(avg/Math.max(1,end-start))
    }
  }
  showLevel(meters[0],avg*radio.volume)
  showLevel(meters[1],peak*radio.volume)
}
setInterval(levels,90)
