// Keep a local draft until the server confirms exactly this revision.
const copyList = value => JSON.parse(JSON.stringify(value));
function canonical(value) {
  return JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
}
const sameList = (a,b) => canonical(a) === canonical(b);
let duringSave = null;
let loaded = false, saving = false, pending = null, latest = null, editOriginal;
let draftKey = 'hopper.draft.';
try {
  draftKey += sessionStorage.hopperTab ||= crypto.randomUUID();
} catch { draftKey += 'current'; }

function syncNotice(message='', retry=false, conflict=false) {
  document.getElementById('sync-note').hidden = !message;
  document.getElementById('sync-text').textContent = message;
  document.getElementById('retry-save').hidden = !retry;
  document.getElementById('use-cloud').hidden = !conflict;
  document.getElementById('save-copy').hidden = !pending;
}
function readyToChange() {
  if (loaded) return true;
  showToast('Wait for the library to connect before making changes.',false);
  return false;
}
function cacheLists() {
  try { localStorage.setItem('mediaData', JSON.stringify(data)); } catch {}
}
function keepDraft() {
  try {
    if (pending) localStorage.setItem(draftKey,JSON.stringify(pending));
    else localStorage.removeItem(draftKey);
    return true;
  } catch { return false; }
}
function receiveLists(raw) {
  const incoming = normalizeData(raw);
  const first = !loaded;
  const changed = !sameList(data,incoming);
  if (saving) { duringSave = incoming; return; }
  latest = incoming;
  if (first) {
    loaded = true;
    try { pending = JSON.parse(localStorage.getItem(draftKey)); } catch {}
  }
  if (pending && sameList(incoming,pending.next)) {
    pending = null;
    keepDraft();
  }
  if (pending) {
    data = copyList(pending.next);
    const conflict = !sameList(incoming,pending.base);
    setStatus('Unsaved','local');
    syncNotice(conflict ? 'Library changed elsewhere. Save your draft before loading the latest list.' :
      'Unsaved changes on this device.', !conflict, conflict);
    if (first) render();
    return;
  }
  syncNotice();
  data = copyList(incoming);
  cacheLists();
  if (first || changed) render();
  setStatus('Connected','online');
}
function useCloud() {
  if (!pending || saving || !latest) return;
  exportBackupJson();
  try { localStorage.setItem(draftKey+'.backup', JSON.stringify(pending)); }
  catch { return syncNotice('Cannot store a backup. Keep this tab open.',false,true); }
  pending = null;
  keepDraft();
  undoStack.length = 0;
  updateUndoButtons();
  receiveLists(latest);
}
function saveToFirebase() {
  if (!loaded) { newUndo = null; return; }
  if (newUndo) {
    newUndo.after = copyList(data);
    undoStack.push(newUndo);
    if (undoStack.length > 20) undoStack.shift();
    newUndo = null;
    updateUndoButtons();
  }
  if (!db) return; // isolated preview
  pending = {base:pending?.base || latest, next:copyList(data)};
  keepDraft();
  flushDraft();
}
async function flushDraft() {
  if (!pending || saving || !db) return;
  const job = pending;
  duringSave = null;
  saving = true;
  setStatus('Saving…','saving');
  const stored = keepDraft();
  syncNotice(stored ? '' : 'Draft storage unavailable. Keep this tab open.');
  const timer = setTimeout(() => syncNotice('Waiting for connection. Changes are pending.'),6000);
  try {
    const result = await db.ref('media').transaction(raw => {
      // Firebase retries this comparison against current server state.
      if (!loaded || SECTION_KEYS.some(key=>raw?.[key] != null && !Array.isArray(raw[key]))) return;
      if (!sameList(normalizeData(raw),job.base)) return;
      return {...raw,...job.next};
    }, undefined, false);
    const server = normalizeData(result.snapshot.val());
    if (!result.committed && !sameList(server,job.next)) {
      latest = server;
      setStatus('Conflict','local');
      syncNotice('Library changed elsewhere. Save your draft before loading the latest list.',false,true);
      return;
    }
    latest = server;
    pending = sameList(pending.next,server) ? null : {base:server,next:pending.next};
    keepDraft();
    cacheLists();
    syncNotice();
    if (pending) queueMicrotask(flushDraft);
    else setStatus('Saved','online');
  } catch {
    setStatus('Unsaved','local');
    syncNotice(keepDraft() ? 'Not synced. Draft saved on this device.' : 'Not synced. Keep this tab open.',true);
  } finally {
    clearTimeout(timer);
    saving = false;
    if (duringSave && !pending && !sameList(duringSave,job.base) && !sameList(duringSave,job.next)) receiveLists(duringSave);
    duringSave = null;
  }
}
let newUndo;
function pushUndo(description, target) {
  newUndo = {description,before:copyList(data),target:target && copyList(target)};
}
function locate(lists, item) {
  if (!item) return null;
  const found = [];
  for (const key of SECTION_KEYS) lists[key].forEach((row,index) => {
    if (sameList(row,item)) found.push({key,index});
  });
  return found.length === 1 ? found[0] : null;
}
// Reverse only the affected card. Never restore a stale whole-library snapshot.
function inverse(entry, current) {
  const {before,after,target} = entry;
  if (sameList(after,current)) return copyList(before);
  const next = copyList(current);
  const flat = lists => SECTION_KEYS.flatMap(k=>lists[k]);
  const added = flat(after).filter(item=>!locate(before,item));
  const removed = flat(before).filter(item=>!locate(after,item));
  if (added.length>1 || removed.length>1) return null;
  const old = removed[0] || target;
  const updated = added[0] || (!removed.length && target);
  if (updated) {
    const at = locate(next,updated), was = locate(after,updated);
    if (!at || !was || at.key !== was.key) return null;
    next[at.key].splice(at.index,1);
  }
  if (old) {
    const at = locate(before,old);
    if (!at || flat(next).some(item=>sameList(item,old))) return null;
    const rows = next[at.key];
    const neighbor = before[at.key].slice(at.index+1).map(row=>rows.findIndex(r=>sameList(r,row))).find(i=>i>=0);
    rows.splice(neighbor ?? rows.length,0,copyList(old));
  }
  return next;
}
function undoLastAction() {
  if (!readyToChange()) return;
  const entry = undoStack.pop();
  if (!entry) return;
  const next = inverse(entry,data);
  updateUndoButtons();
  if (!next) return showToast('That card changed elsewhere. Undo skipped.',false);
  data = next;
  saveToFirebase();
  render();
  showToast('Undid: '+entry.description,false);
}
window.addEventListener('beforeunload',event=>{
  if (pending) { event.preventDefault(); event.returnValue = ''; }
});
