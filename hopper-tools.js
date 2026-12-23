// Never send a file path or a playback position to the dashboard.
const remoteHome = 'http://mattybook.local:1976/';
let report = {};
const fingerprints = new Map();
let searchTimer, lookupVersion = 0;
const quickDialog = document.getElementById('quick-picker');
const pickerInput = document.getElementById('picker-query');
const pickerList = document.getElementById('picker-list');
const pickerStatus = document.getElementById('picker-status');

function localMovie(item) {
  if (item.type === 'series') return '';
  const direct = String(item.url || '').startsWith(remoteHome + '#play=') ?
    item.url.slice((remoteHome + '#play=').length) : '';
  const slug = Object.entries(report.ready || {}).find(([key, id]) =>
    /^[a-z0-9]+$/.test(key) && (key === direct || (item.tmdbId && String(id) === String(item.tmdbId)) ||
    (!item.tmdbId && item.filmRemote === key)));
  return slug ? remoteHome + '#play=' + slug[0] : '';
}

function duplicateSection(candidate) {
  return SECTION_KEYS.find(key => data[key].some(item => {
    const type = inferMediaType(item);
    if (type !== 'other' && inferMediaType(candidate) !== 'other' && type !== inferMediaType(candidate)) return false;
    if (item.tmdbId && candidate.tmdbId) return String(item.tmdbId) === String(candidate.tmdbId);
    return item.name.trim().toLowerCase() === candidate.name.toLowerCase() &&
      (!item.year || !candidate.year || String(item.year) === String(candidate.year));
  }));
}

function openPicker() {
  if (!readyToChange()) return;
  pickerInput.value = filterState.query.trim();
  quickDialog.showModal();
  pickerInput.focus();
  pickerInput.select();
  queueLookup();
}

function queueLookup() {
  clearTimeout(searchTimer);
  const version = ++lookupVersion;
  const query = pickerInput.value.trim();
  pickerList.replaceChildren();
  pickerStatus.textContent = query ? 'Looking up titles…' : 'Choose a poster to add it to the Hopper.';
  if (query) searchTimer = setTimeout(() => findPosters(query, version), 300);
}

async function findPosters(query, version) {
  try {
    let dated = query.match(/^(.+?)\s+\(?(19\d{2}|20\d{2})\)?$/);
    if (dated && Number(dated[2]) > new Date().getFullYear()+3) dated = null;
    const term = dated ? dated[1] : query;
    const params = new URLSearchParams({api_key: TMDB_API_KEY, query: term});
    const response = await fetch('https://api.themoviedb.org/3/search/multi?' + params);
    if (!response.ok) throw Error();
    const result = await response.json();
    if (version !== lookupVersion || !quickDialog.open) return;
    let matches = result.results.filter(r => ['movie','tv'].includes(r.media_type) &&
      (!dated || (r.release_date || r.first_air_date || '').startsWith(dated[2])));
    if (dated && !query.endsWith(')')) {
      params.set('query',query);
      const extra = await fetch('https://api.themoviedb.org/3/search/multi?' + params).then(r=>r.json()).catch(()=>null);
      if (version !== lookupVersion || !quickDialog.open) return;
      const literal = (extra?.results || []).filter(r => ['movie','tv'].includes(r.media_type) &&
        (!matches.length || (r.title || r.name || '').toLowerCase() === query.toLowerCase()));
      matches = [...matches,...literal.filter(r=>!matches.some(m=>m.id===r.id && m.media_type===r.media_type))];
    }
    const exact = r => (r.title || r.name || '').toLowerCase() === term.toLowerCase();
    matches.sort((a,b) => Number(exact(b)) - Number(exact(a)));
    matches.splice(12);
    pickerStatus.textContent = matches.length ? 'Choose a poster to add it to the Hopper.' : 'No matches. Try another title or add it manually.';
    for (const r of matches) {
      const movie = r.media_type === 'movie';
      const card = {name: movie ? r.title : r.name, tmdbId: r.id, type: movie ? 'movie' : 'series',
        year: (r.release_date || r.first_air_date || '').slice(0,4), episode: movie ? '' : 'Episode 1',
        url: '', source: '', image: r.poster_path ? TMDB_IMAGE_BASE + r.poster_path : ''};
      const section = duplicateSection(card);
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = Boolean(section);
      const label = section ? 'In ' + SECTION_LABELS[section] : localMovie(card) ? 'Film Remote' : '+ Hopper';
      button.innerHTML = (card.image ? '<img loading="lazy" alt="" src="' + escapeHtml(card.image) + '">' : '<span class="no-art">No poster</span>') +
        '<strong>' + escapeHtml(card.name) + '</strong><small>' + escapeHtml([card.year, movie ? 'Movie' : 'Series'].filter(Boolean).join(' · ')) +
        '</small><span>' + label + '</span>';
      button.onclick = () => {
        if (!readyToChange() || duplicateSection(card) || version !== lookupVersion || !quickDialog.open) return;
        pushUndo('Added ' + card.name);
        card.cardId = crypto.randomUUID();
        card.addedAt = new Date().toISOString().slice(0,10);
        data.hopper.unshift(card);
        saveToFirebase();
        quickDialog.close();
        resetFilters();
        document.getElementById('hopper').scrollIntoView({block:'start'});
        showToast('Added ' + card.name + ' to the Hopper', true);
      };
      pickerList.append(button);
    }
  } catch (_) {
    if (version === lookupVersion) pickerStatus.textContent = 'Search unavailable. Try again or add manually.';
  }
}

pickerInput.addEventListener('input', queueLookup);
quickDialog.addEventListener('close', () => { ++lookupVersion; clearTimeout(searchTimer); });
function manualAdd() {
  quickDialog.close();
  openModal('hopper');
  document.getElementById('item-name').value = pickerInput.value.trim();
}

async function readReport(value) {
  report = value || {};
  const urls = SECTION_KEYS.flatMap(k => data[k].map(i => i.url)).filter(u => u && !fingerprints.has(u));
  if (crypto.subtle) await Promise.all([...new Set(urls)].map(async u => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(u));
    fingerprints.set(u, Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join(''));
  }));
  if (!drag) updateTools();
}

function linkStatus(item) {
  if (localMovie(item) && (!preferStream || !item.url || item.url.startsWith(remoteHome))) return 'local';
  if (!safeUrl(item.url)) return 'missing';
  if (item.url.startsWith(remoteHome)) return report.checkedAt ? 'unavailable' : 'pending';
  return report.results?.[fingerprints.get(item.url)] || 'pending';
}

function updateTools() {
  const all = SECTION_KEYS.flatMap(k => data[k]);
  const count = all.filter(i => ['missing','broken','unavailable'].includes(linkStatus(i))).length;
  document.getElementById('check-btn').textContent = count ? 'Links to fix · ' + count : 'Link checks';
  document.getElementById('scan-mac').hidden = !filterState.downloads;
  document.getElementById('downloads-btn').textContent = 'My Downloads · ' + all.filter(localMovie).length;
  document.getElementById('downloads-btn').setAttribute('aria-pressed', String(filterState.downloads));
  if (document.getElementById('review-links').open) showReport();
}

function showReport() {
  const dialog = document.getElementById('review-links');
  const list = document.getElementById('review-list');
  list.replaceChildren();
  const labels = {broken:'Unavailable',missing:'Add a link',unavailable:'Local copy unavailable',
    restricted:'Sign-in or verification',unknown:'Could not reach',unchecked:'Site or redirect outside supported list',pending:'Awaiting next Mac check'};
  const rows = SECTION_KEYS.flatMap(section => data[section].map((item,index) => ({item,section,index,status:linkStatus(item)})));
  const time = new Date(report.checkedAt);
  const stale = Date.now() - time > 8*86400000;
  const when = isNaN(time) ? 'First check pending' : (stale ? 'Check overdue · Last run ' : 'Checked ') + time.toLocaleDateString();
  document.getElementById('check-date').textContent = when + ' · ' + rows.filter(r => r.status === 'ok').length +
    ' pages reached · ' + rows.filter(r => r.status === 'local').length + ' local';
  for (const [status,label] of Object.entries(labels)) {
    for (const {item,section,index} of rows.filter(r => r.status === status)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.innerHTML = '<span><strong>' + escapeHtml(item.name) + '</strong><small>' + label + ' · ' +
        SECTION_LABELS[section] + '</small></span><span>Find link ↗</span>';
      button.onclick = () => { dialog.close(); openQuickSearchForCard(new Event('click'),section,index); };
      list.append(button);
    }
  }
  if (!list.childElementCount) list.textContent = 'No links need review.';
  if (!dialog.open) dialog.showModal();
}

let preferStream = false;
try { preferStream = localStorage.getItem('preferStreams') === 'yes'; } catch {}
const streamSwitch = document.getElementById('prefer-stream');
streamSwitch.setAttribute('aria-pressed',String(preferStream));
streamSwitch.title = 'Open saved streams first when away from home';
function toggleStreams() {
  preferStream = !preferStream;
  try { localStorage.setItem('preferStreams',preferStream ? 'yes' : 'no'); } catch {}
  streamSwitch.setAttribute('aria-pressed',String(preferStream));
  render();
}
document.addEventListener('error',event=>{
  const img = event.target;
  if (!img.matches?.('img[data-fallback]')) return;
  const label = document.createElement('div');
  label.className = 'card-poster-placeholder';
  label.textContent = img.dataset.fallback;
  img.replaceWith(label);
},true);
