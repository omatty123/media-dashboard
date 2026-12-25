// Only contact the station chosen by the listener.
const feeds = {
  WCMP: {dial:'1350 AM', url:'https://ice26.securenetsystems.net/WCMPAM'},
  WSAU: {dial:'550 AM', url:'https://playerservices.streamtheworld.com/api/livestream-redirect/WSAUAMFM.mp3'},
  WFON: {dial:'107.1 FM', url:'https://ice23.securenetsystems.net/WFON'},
  WQTC: {dial:'102.3 FM', url:'https://us2.maindigitalstream.com/ssl/WQTC'},
  WRLS: {dial:'92.3 FM', url:'https://ice26.securenetsystems.net/WRLS'},
  WIMI: {dial:'99.7 FM', url:'https://stream.civicmedia.us/WIMI'}
}
const rate = 44100
const batch = 16, before = 6, after = 4
const freshSeconds = 2.25

// A decoder needs preceding frames to settle. WebKit also trims frames
// from its output. Decode overlapping groups, then keep exactly one batch.
async function decodeGroup(decoder, frames, mp3 = false) {
  const size = frames.reduce((n, f) => n + f.length, 0)
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const frame of frames) { bytes.set(frame, offset); offset += frame.length }
  // Read frame timing before decodeAudioData takes ownership of the buffer.
  const timing = mp3 ? mp3Frame(bytes, 0) : {
    rate: [96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350][(bytes[2] >> 2) & 15],
    samples: 1024
  }
  if (!timing?.rate) throw Error('Unknown station format')
  const audio = await decoder.decodeAudioData(bytes.buffer)
  const frameLength = timing.samples * audio.sampleRate / timing.rate
  const length = Math.round(batch * frameLength)
  const start = Math.round(before * frameLength)
  if (audio.length < start + length) throw Error('Short audio block')
  const buffer = decoder.createBuffer(1, length, audio.sampleRate)
  const out = buffer.getChannelData(0)
  for (let i = 0; i < audio.numberOfChannels; ++i) {
    const data = audio.getChannelData(i)
    for (let j = 0; j < length; ++j) out[j] += data[start + j] / audio.numberOfChannels
  }
  return buffer
}

// MPEG Layer III. WSAU uses MPEG 2.5 at 11025 Hz, with 576 samples per frame.
function mp3Frame(data, i) {
  const head = data[i+1], bits = data[i+2]
  const version = (head >> 3) & 3
  if (data[i] !== 255 || (head & 230) !== 226 || version === 1) return null
  const kbps = (version === 3
    ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
    : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bits >> 4]
  const rate = [44100,48000,32000][(bits >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4)
  if (!kbps || !rate) return null
  const samples = version === 3 ? 1152 : 576
  const size = Math.floor(samples * kbps * 125 / rate) + ((bits >> 1) & 1)
  return {size, rate, samples}
}

async function receive(station, signal, deliver) {
  const decoder = new OfflineAudioContext(2, rate, rate)
  const response = await fetch(feeds[station].url, {signal, cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer'})
  if (!response.ok || !response.body) throw Error('Station unavailable')
  const mp3 = /audio\/(mpeg|mp3)/i.test(response.headers.get('content-type') || '')
  const stream = response.body.getReader()
  let tail = new Uint8Array(0)
  const frames = []
  while (!signal.aborted) {
    const {done, value} = await stream.read()
    if (done) throw Error('Station disconnected')
    const bytes = new Uint8Array(tail.length + value.length)
    bytes.set(tail); bytes.set(value, tail.length)
    let i = 0
    while (i + 7 <= bytes.length) {
      if (bytes[i] !== 255) { i++; continue }
      let size
      if (mp3) {
        size = mp3Frame(bytes, i)?.size
        if (!size) { i++; continue }
        if (i + size + 3 > bytes.length) break
        if (!mp3Frame(bytes, i + size)) { i++; continue }
      } else {
        if ((bytes[i+1] & 246) !== 240) { i++; continue }
        size = ((bytes[i+3] & 3) << 11) | (bytes[i+4] << 3) | (bytes[i+5] >> 5)
        if (size < 7) { i++; continue }
        if (i + size > bytes.length) break
      }
      frames.push(bytes.slice(i, i + size)); i += size
      if (frames.length === before + batch + after) {
        const audio = await decodeGroup(decoder, frames, mp3)
        if (signal.aborted) return
        deliver(audio)
        frames.splice(0, batch)
      }
    }
    tail = bytes.slice(i)
  }
}

class Radio {
  constructor(update) {
    this.station = 'WCMP'
    this.update = update
    this.playing = false
    this.delay = 0
    this.nodes = new Set()
    this.blocks = []
    this.origin = null
    this.volume = 0.55
  }
  setVolume(value) {
    this.volume = value
    if (this.gain) this.gain.gain.setTargetAtTime(value, this.ctx.currentTime, .015)
  }
  setDelay(seconds) {
    if (seconds === this.delay) return
    this.delay = seconds
    this.unschedule()
    if (this.playing) this.tick()
  }
  unschedule() {
    for (const node of this.nodes) { node.stop(); node.disconnect() }
    this.nodes.clear()
    this.scheduledTo = -1
    this.startsAt = Infinity
  }
  play() {
    if (this.playing) return
    try {
      if (!this.ctx) {
        const ctx = this.ctx = new AudioContext()
        this.gain = ctx.createGain()
        this.gain.gain.value = this.volume
        this.gain.connect(ctx.destination)
      }
      this.playing = true
      this.ctx.resume().catch(() => { if (this.playing) this.stop('Tap Play to resume') })
      this.retries = 0
      this.connect()
      this.timer = setInterval(() => this.tick(), 100)
    } catch { this.stop('Audio unavailable in this browser') }
  }
  connect() {
    this.reset()
    this.update('Connecting…')
    const controller = this.controller = new AbortController()
    this.lastPacket = performance.now()
    receive(this.station, controller.signal, buffer => {
      this.lastPacket = performance.now()
      this.retries = 0
      this.blocks.push({buffer, at:this.end})
      this.end += buffer.duration
      while (this.blocks[0].at < this.end - 130) this.blocks.shift()
      // Let the station finish its initial burst before fixing the live position.
      if (this.origin === null && this.end >= freshSeconds && !this.prime) {
        this.prime = setTimeout(() => {
          this.origin = this.ctx.currentTime + .08 - (this.end - freshSeconds)
          this.prime = null
          this.tick()
        }, 300)
      }
      this.tick()
    }).catch(() => { if (!controller.signal.aborted) this.retry() })
  }
  reset() {
    this.controller?.abort()
    this.controller = null
    clearTimeout(this.prime); this.prime = null
    this.unschedule()
    this.blocks = []
    this.origin = null
    this.end = 0
  }
  retry() {
    if (!this.playing || !this.controller) return
    this.reset()
    if (++this.retries > 3) { this.stop('Station unavailable. Try Play again.'); return }
    this.update('Reconnecting…')
    this.retryTimer = setTimeout(() => this.connect(), this.retries * 1500)
  }
  stop(message = 'Stopped') {
    this.playing = false
    clearInterval(this.timer)
    clearTimeout(this.retryTimer)
    this.reset()
    this.ctx?.suspend().catch(() => {})
    this.update(message)
  }
  tick() {
    if (!this.controller) return
    // Some affiliate redirects take longer than an established stream.
    if (performance.now() - this.lastPacket > (this.blocks.length ? 14000 : 22000)) { this.retry(); return }
    if (this.ctx.state !== 'running') {
      if (this.ctx.state === 'interrupted' || this.ctx.state === 'suspended') this.update('Audio paused')
      return
    }
    if (this.origin === null) return
    const now = this.ctx.currentTime
    const clock = this.origin + this.delay
    const position = now - clock
    const left = this.blocks[0].at - position
    if (left > .1) { this.update('Buffering · ' + Math.ceil(left) + ' s'); return }
    if (this.end < position) { this.update('Buffering…'); return }
    for (const {buffer,at} of this.blocks) {
      if (at > position + 2.5) break
      if (at + buffer.duration <= position || at < this.scheduledTo - .00001) continue
      const start = Math.max(now + .012, clock + at)
      const offset = Math.max(0, start - clock - at)
      if (offset >= buffer.duration) continue
      const node = this.ctx.createBufferSource()
      node.buffer = buffer
      node.connect(this.gain)
      node.onended = () => { this.nodes.delete(node); node.disconnect() }
      node.start(start, offset)
      this.nodes.add(node)
      this.startsAt = Math.min(this.startsAt, start)
      this.scheduledTo = at + buffer.duration
    }
    const audible = this.nodes.size && now >= this.startsAt && position < this.scheduledTo
    this.update(audible ? (this.delay ? 'Playing on delay' : 'LIVE') : 'Buffering…')
  }
}

// Keep the live stream in the iPhone media player. Sending an unbounded
// AAC stream through createMediaElementSource yields silence on WebKit.
// Seek once in the native buffer, then leave playback independent of JS.
class PhoneRadio {
  constructor(update) {
    this.station = 'WCMP'
    this.update = update
    this.playing = false
    this.volume = .55
    this.delay = 0
  }
  setVolume(value) {
    this.volume = value
    if (this.audio) this.audio.volume = value
  }
  setDelay(seconds) {
    if (this.delay === seconds) return
    this.delay = seconds
    if (this.playing) this.align()
  }
  align() {
    const a = this.audio
    if (!a || a.paused || this.origin == null) return
    this.pending = true
    if (a.seeking || !a.buffered.length) return
    const start = a.buffered.start(0)
    const end = a.buffered.end(a.buffered.length - 1)
    const live = Math.min(performance.now()/1000 - this.origin, Math.max(start, end - .2))
    const target = live - this.delay
    if (target < start - .05) {
      // Leave the native connection running as the requested history builds.
      a.muted = true
      this.update('Buffering · ' + Math.ceil(start - target) + ' s')
      return
    }
    if (Math.abs(a.currentTime - target) > .1) {
      if (!a.seekable.length || target < a.seekable.start(0) - .05) {
        this.stop('Delay unavailable. Tap LIVE.')
        return
      }
      try { a.currentTime = Math.max(start, target) }
      catch { this.stop('Delay unavailable. Tap LIVE.'); return }
    }
    this.pending = false
    if (!a.seeking) this.ready()
  }
  ready() {
    if (!this.playing) return
    if (this.pending) { this.align(); return }
    this.audio.muted = false
    this.update(this.delay ? 'Playing on delay' : 'LIVE')
  }
  mediaControls() {
    const session = navigator.mediaSession
    if (!session) return
    try {
      session.metadata = new MediaMetadata({title:'Packers Radio', artist:this.station + ' · ' + feeds[this.station].dial})
    } catch {}
    for (const [action, handler] of Object.entries({
      play: () => this.play(), pause: () => this.audio?.pause(), stop: () => this.stop()
    })) {
      try { session.setActionHandler(action, handler) } catch {}
    }
  }
  connect() {
    try {
      if (navigator.audioSession) {
        this.previousType = navigator.audioSession.type
        navigator.audioSession.type = 'playback'
      }
    } catch {}
    const a = this.audio = new Audio()
    a.preload = 'none'
    a.setAttribute('playsinline', '')
    a.volume = this.volume
    a.muted = this.delay > 0
    document.body.append(a)
    this.origin = null
    this.pending = true
    a.onplaying = () => {
      if (this.audio !== a || a.paused) return
      this.playing = true
      if (this.origin == null) {
        const end = a.buffered.length ? a.buffered.end(a.buffered.length - 1) : 0
        this.origin = performance.now()/1000 - Math.max(a.currentTime, end - freshSeconds)
      }
      this.ready()
    }
    a.ontimeupdate = a.onprogress = () => { if (this.pending) this.align() }
    a.onseeked = () => this.ready()
    a.onwaiting = () => { if (this.playing && !this.pending) this.update('Buffering…') }
    a.onpause = () => {
      if (this.audio !== a || !a.paused) return
      this.playing = false
      this.pending = true
      this.update('Paused')
    }
    a.onended = a.onerror = () => {
      if (this.audio === a) this.stop('Station disconnected. Tap Play.')
    }
    a.src = feeds[this.station].url
    this.mediaControls()
  }
  play() {
    if (this.playing) return
    try {
      if (!this.audio) this.connect()
      const a = this.audio
      this.playing = true
      this.update('Connecting…')
      a.play().catch(() => {
        if (this.audio === a && this.playing) this.stop('Couldn’t play. Tap Play to retry.')
      })
    } catch { this.stop('Audio unavailable in this browser') }
  }
  stop(message = 'Stopped') {
    this.playing = false
    const a = this.audio
    if (a) {
      this.audio = null
      a.onpause = a.onplaying = a.ontimeupdate = a.onprogress = a.onwaiting = null
      a.onended = a.onerror = a.onseeked = null
      a.pause()
      a.removeAttribute('src')
      a.load()
      a.remove()
      for (const action of ['play','pause','stop']) {
        try { navigator.mediaSession?.setActionHandler(action, null) } catch {}
      }
      try { if (navigator.mediaSession) navigator.mediaSession.metadata = null } catch {}
      try { if (this.previousType) navigator.audioSession.type = this.previousType } catch {}
    }
    this.update(message)
  }
}
