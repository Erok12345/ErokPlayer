// ─── INDEXEDDB ───────────────────────────────────────────────────────────────
const DB_NAME = 'cassette_db', DB_VERSION = 1, STORE = 'tracks';
let db = null;

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = e => { if (!e.target.result.objectStoreNames.contains(STORE)) e.target.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = e => { db = e.target.result; res(); };
    r.onerror   = e => rej(e.target.error);
  });
}
const dbTx  = (mode) => db.transaction(STORE, mode).objectStore(STORE);
const dbAll = () => new Promise((res,rej) => { const r = dbTx('readonly').getAll(); r.onsuccess = () => res(r.result||[]); r.onerror = () => rej(r.error); });
const dbPut = t  => new Promise((res,rej) => { const r = dbTx('readwrite').put(t);    r.onsuccess = res; r.onerror = () => rej(r.error); });
const dbDel = id => new Promise((res,rej) => { const r = dbTx('readwrite').delete(id); r.onsuccess = res; r.onerror = () => rej(r.error); });
const dbClr = () => new Promise((res,rej) => { const r = dbTx('readwrite').clear();    r.onsuccess = res; r.onerror = () => rej(r.error); });

// ─── STATE ───────────────────────────────────────────────────────────────────
let tracks = [], currentIndex = -1;
let isPlaying = false, isShuffle = false, isRepeat = false, isDragging = false;
let currentBlobUrl = null;
let shuffleQueue = [], shufflePos = -1;

function buildShuffle() {
  const arr = tracks.map((_,i) => i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  // move current track to front so it doesn't replay immediately
  if (currentIndex >= 0) {
    const ci = arr.indexOf(currentIndex);
    if (ci > 0) [arr[0], arr[ci]] = [arr[ci], arr[0]];
  }
  shuffleQueue = arr;
  shufflePos   = 0;
}

// ─── AUDIO ───────────────────────────────────────────────────────────────────
const audio = new Audio();
audio.volume = 0.8;

// ─── DOM ─────────────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const btnPlay = $('btnPlay'), btnPrev = $('btnPrev'), btnNext = $('btnNext');
const btnShuffle = $('btnShuffle'), btnRepeat = $('btnRepeat'), btnClearAll = $('btnClearAll');
const fileInput = $('fileInput'), searchInput = $('searchInput');
const progressBar = $('progressBar'), progressFill = $('progressFill'), progressThumb = $('progressThumb');
const timeCurrent = $('timeCurrent'), timeDuration = $('timeDuration');
const trackName = $('trackName'), trackMeta = $('trackMeta');
const volumeSlider = $('volumeSlider'), volValue = $('volValue');
const playlistEl = $('playlist'), plEmpty = $('plEmpty'), trackCount = $('trackCount');
const dropOverlay = $('dropOverlay'), storageUsed = $('storageUsed'), storageBar = $('storageBar');
const reelLeft = $('reelLeft'), reelRight = $('reelRight'), tapeLine = $('tapeLine');

// ─── INIT ─────────────────────────────────────────────────────────────────────
async function init() {
  await openDB();
  tracks = await dbAll();
  tracks.sort((a,b) => a.order - b.order);
  renderPlaylist();
  updateStorageInfo();
  if (tracks.length) { currentIndex = 0; loadTrack(0, false); }
}

// ─── ADD FILES ────────────────────────────────────────────────────────────────
function addFiles(files) {
  Array.from(files).filter(f => f.type.startsWith('audio/')).forEach(file => {
    const reader = new FileReader();
    reader.addEventListener('load', async e => {
      const buffer = e.target.result;
      const blob   = new Blob([buffer], { type: file.type });
      const url    = URL.createObjectURL(blob);
      const dur    = await new Promise(res => {
        const t = new Audio();
        t.addEventListener('loadedmetadata', () => { res(t.duration||0); URL.revokeObjectURL(url); });
        t.addEventListener('error',          () => { res(0);             URL.revokeObjectURL(url); });
        t.src = url;
      });
      const track = {
        id: Date.now() + '_' + Math.random().toString(36).slice(2),
        name: file.name.replace(/\.[^/.]+$/, ''),
        duration: dur, size: file.size,
        mimeType: file.type || 'audio/mpeg',
        order: tracks.length, buffer,
      };
      await dbPut(track);
      tracks.push(track);
      if (isShuffle) buildShuffle();
      renderPlaylist();
      updateStorageInfo();
      if (tracks.length === 1 && currentIndex === -1) { currentIndex = 0; loadTrack(0, false); }
    });
    reader.readAsArrayBuffer(file);
  });
}

// ─── LOAD TRACK ───────────────────────────────────────────────────────────────
function loadTrack(index, autoplay = false) {
  if (index < 0 || index >= tracks.length) return;
  currentIndex = index;
  const track  = tracks[index];
  if (currentBlobUrl) { URL.revokeObjectURL(currentBlobUrl); currentBlobUrl = null; }
  const blob = new Blob([track.buffer], { type: track.mimeType || 'audio/mpeg' });
  currentBlobUrl = URL.createObjectURL(blob);
  audio.src = currentBlobUrl;
  trackName.textContent = track.name;
  trackMeta.textContent = (track.duration ? formatTime(track.duration) : '—') + '  ·  ' + formatSize(track.size);
  renderPlaylist();
  if (autoplay) audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  else setPlaying(false);
}

// ─── PLAYBACK ─────────────────────────────────────────────────────────────────
function togglePlay() {
  if (!tracks.length) return;
  if (currentIndex === -1) { loadTrack(0, true); return; }
  if (isPlaying) { audio.pause(); setPlaying(false); }
  else audio.play().then(() => setPlaying(true)).catch(console.error);
}

function setPlaying(state) {
  isPlaying = state;
  btnPlay.textContent = state ? '⏸' : '▶';
  reelLeft.classList.toggle('spinning',       state);
  reelRight.classList.toggle('spinning-slow', state);
  tapeLine.classList.toggle('moving',         state);
}

function getNextIndex() {
  if (!tracks.length) return -1;
  if (isShuffle) {
    shufflePos++;
    if (shufflePos >= shuffleQueue.length) { buildShuffle(); shufflePos = 0; }
    return shuffleQueue[shufflePos];
  }
  return (currentIndex + 1) % tracks.length;
}

function getPrevIndex() {
  if (!tracks.length) return -1;
  if (isShuffle) {
    shufflePos = Math.max(0, shufflePos - 1);
    return shuffleQueue[shufflePos];
  }
  return (currentIndex - 1 + tracks.length) % tracks.length;
}

function playNext() { const i = getNextIndex(); if (i >= 0) loadTrack(i, true); }
function playPrev() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const i = getPrevIndex(); if (i >= 0) loadTrack(i, true);
}

// ended event — respects shuffle
audio.addEventListener('ended', () => {
  if (isRepeat) { audio.currentTime = 0; audio.play(); return; }
  playNext();
});

// ─── PROGRESS ─────────────────────────────────────────────────────────────────
audio.addEventListener('timeupdate', () => {
  if (isDragging) return;
  const pct = audio.duration ? audio.currentTime / audio.duration : 0;
  setProgress(pct);
  timeCurrent.textContent = formatTime(audio.currentTime);
});
audio.addEventListener('loadedmetadata', () => {
  timeDuration.textContent = formatTime(audio.duration);
  if (currentIndex >= 0 && tracks[currentIndex] && !tracks[currentIndex].duration) {
    tracks[currentIndex].duration = audio.duration;
    trackMeta.textContent = formatTime(audio.duration) + '  ·  ' + formatSize(tracks[currentIndex].size);
  }
});

function setProgress(pct) {
  progressFill.style.width = (pct * 100) + '%';
  progressThumb.style.left  = (pct * 100) + '%';
}
function seekTo(clientX) {
  const rect = progressBar.getBoundingClientRect();
  const pct  = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  setProgress(pct);
  timeCurrent.textContent = formatTime(pct * (audio.duration || 0));
  if (audio.duration) audio.currentTime = pct * audio.duration;
}

progressBar.addEventListener('mousedown',  e => { isDragging = true; seekTo(e.clientX); });
document.addEventListener('mousemove',     e => { if (isDragging) seekTo(e.clientX); });
document.addEventListener('mouseup',       () => { isDragging = false; });
progressBar.addEventListener('touchstart', e => { isDragging = true; seekTo(e.touches[0].clientX); }, { passive: true });
document.addEventListener('touchmove',     e => { if (isDragging) seekTo(e.touches[0].clientX); }, { passive: true });
document.addEventListener('touchend',      () => { isDragging = false; });

// ─── VOLUME ───────────────────────────────────────────────────────────────────
volumeSlider.addEventListener('input', () => {
  audio.volume = volumeSlider.value;
  volValue.textContent = Math.round(volumeSlider.value * 100);
});

// ─── BUTTONS ─────────────────────────────────────────────────────────────────
btnPlay.addEventListener('click', togglePlay);
btnNext.addEventListener('click', playNext);
btnPrev.addEventListener('click', playPrev);

btnShuffle.addEventListener('click', () => {
  isShuffle = !isShuffle;
  btnShuffle.classList.toggle('active', isShuffle);
  if (isShuffle) buildShuffle();
});
btnRepeat.addEventListener('click', () => {
  isRepeat = !isRepeat;
  btnRepeat.classList.toggle('active', isRepeat);
});

btnClearAll.addEventListener('click', async () => {
  if (!tracks.length || !confirm('Удалить все треки?')) return;
  audio.pause(); audio.src = '';
  if (currentBlobUrl) { URL.revokeObjectURL(currentBlobUrl); currentBlobUrl = null; }
  await dbClr();
  tracks = []; currentIndex = -1; shuffleQueue = []; shufflePos = -1;
  setPlaying(false);
  trackName.textContent = 'NO TRACK LOADED'; trackMeta.textContent = '——';
  timeCurrent.textContent = '0:00'; timeDuration.textContent = '0:00';
  setProgress(0);
  if (searchInput) searchInput.value = '';
  renderPlaylist(); updateStorageInfo();
});

// ─── DELETE TRACK ─────────────────────────────────────────────────────────────
async function deleteTrack(id, idx) {
  const wasActive = idx === currentIndex, wasPlaying = isPlaying;
  if (wasActive) {
    audio.pause(); audio.src = '';
    if (currentBlobUrl) { URL.revokeObjectURL(currentBlobUrl); currentBlobUrl = null; }
    setPlaying(false);
  }
  await dbDel(id);
  tracks.splice(idx, 1);
  tracks.forEach((t, i) => { t.order = i; dbPut(t); });
  if (isShuffle) buildShuffle();

  if (!tracks.length) {
    currentIndex = -1;
    trackName.textContent = 'NO TRACK LOADED'; trackMeta.textContent = '——';
    timeCurrent.textContent = '0:00'; timeDuration.textContent = '0:00';
    setProgress(0);
  } else if (wasActive) {
    currentIndex = Math.min(idx, tracks.length - 1);
    loadTrack(currentIndex, wasPlaying);
  } else if (idx < currentIndex) {
    currentIndex--;
  }
  renderPlaylist(); updateStorageInfo();
}

// ─── FILE INPUT & DRAG DROP ───────────────────────────────────────────────────
fileInput.addEventListener('change', e => { addFiles(e.target.files); fileInput.value = ''; });

let dragCounter = 0;
document.addEventListener('dragenter', e => { e.preventDefault(); dragCounter++; dropOverlay.classList.add('visible'); });
document.addEventListener('dragleave', () => { if (--dragCounter <= 0) { dragCounter = 0; dropOverlay.classList.remove('visible'); } });
document.addEventListener('dragover',  e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault(); dragCounter = 0; dropOverlay.classList.remove('visible');
  if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});

// ─── SEARCH ───────────────────────────────────────────────────────────────────
if (searchInput) {
  searchInput.addEventListener('input', () => renderPlaylist());
}

// ─── RENDER PLAYLIST ─────────────────────────────────────────────────────────
function renderPlaylist() {
  playlistEl.querySelectorAll('.pl-item').forEach(el => el.remove());
  trackCount.textContent = tracks.length + ' TRACK' + (tracks.length !== 1 ? 'S' : '');

  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const filtered = tracks
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !query || t.name.toLowerCase().includes(query));

  if (!filtered.length) { plEmpty.style.display = 'flex'; return; }
  plEmpty.style.display = 'none';

  filtered.forEach(({ t: track, i: idx }) => {
    const li = document.createElement('li');
    li.className = 'pl-item' + (idx === currentIndex ? ' active' : '') + (query ? ' match' : '');
    const displayName = query
      ? escapeHtml(track.name).replace(new RegExp(`(${escapeRegex(query)})`, 'gi'), '<mark>$1</mark>')
      : escapeHtml(track.name);
    li.innerHTML = `
      <span class="pl-item-num">${idx + 1}</span>
      <span class="pl-item-name" title="${escapeHtml(track.name)}">${displayName}</span>
      <span class="pl-item-dur">${track.duration ? formatTime(track.duration) : '—'}</span>
      <button class="pl-item-del" title="Удалить">✕</button>
    `;
    li.addEventListener('click', e => { if (e.target.classList.contains('pl-item-del')) return; loadTrack(idx, true); });
    li.querySelector('.pl-item-del').addEventListener('click', e => { e.stopPropagation(); deleteTrack(track.id, idx); });
    playlistEl.appendChild(li);
  });
}

// ─── STORAGE INFO ─────────────────────────────────────────────────────────────
function updateStorageInfo() {
  const total = tracks.reduce((s, t) => s + (t.size || 0), 0);
  storageUsed.textContent = formatSize(total);
  const pct = Math.min(100, (total / (500 * 1024 * 1024)) * 100);
  storageBar.style.width      = pct + '%';
  storageBar.style.background = pct > 80 ? '#e84747' : pct > 50 ? '#f0a500' : '#e8c547';
}

// ─── UTILS ───────────────────────────────────────────────────────────────────
function formatTime(s) { if (!s || isNaN(s)) return '0:00'; return Math.floor(s/60) + ':' + String(Math.floor(s%60)).padStart(2,'0'); }
function formatSize(b) { if (!b) return '0 KB'; return b >= 1048576 ? (b/1048576).toFixed(1)+' MB' : Math.round(b/1024)+' KB'; }
function escapeHtml(s) { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ─── KEYBOARD ─────────────────────────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  switch (e.code) {
    case 'Space':      e.preventDefault(); togglePlay(); break;
    case 'ArrowRight': if (audio.duration) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5); break;
    case 'ArrowLeft':  if (audio.duration) audio.currentTime = Math.max(0, audio.currentTime - 5); break;
    case 'ArrowUp':    volumeSlider.value = Math.min(1, +volumeSlider.value + 0.05); audio.volume = volumeSlider.value; volValue.textContent = Math.round(volumeSlider.value * 100); break;
    case 'ArrowDown':  volumeSlider.value = Math.max(0, +volumeSlider.value - 0.05); audio.volume = volumeSlider.value; volValue.textContent = Math.round(volumeSlider.value * 100); break;
    case 'KeyN':       playNext(); break;
    case 'KeyP':       playPrev(); break;
  }
});

// ─── START ───────────────────────────────────────────────────────────────────
init();
