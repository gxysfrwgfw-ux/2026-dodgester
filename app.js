/* Year Game — scan a Hitster card, hear a song from that card's year. */
'use strict';

/* ---------------- storage ---------------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('yg.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('yg.' + k, JSON.stringify(v)); } catch (e) { toast('Storage full — export a backup and reset history'); } },
};

const DEFAULTS = {
  mix: { cards: 40, billboard: 40, playlists: 20, packs: 0 },
  clipMin: 10, clipMax: 20,
  startMode: 'intro',
  repeat: 'game',
  genres: [],
  enabledPacks: [],
  enabledPlaylists: null, // null = all
};
let S = Object.assign({}, DEFAULTS, LS.get('settings', {}));
S.mix = Object.assign({}, DEFAULTS.mix, S.mix || {});
const saveSettings = () => LS.set('settings', S);

let sources = LS.get('sources', { playlists: [], packs: [] });
const saveSources = () => LS.set('sources', sources);
let cache = LS.get('cache', {});          // song key -> resolved info or {fail:reason}
let saveCacheTimer = null;
const saveCache = () => { clearTimeout(saveCacheTimer); saveCacheTimer = setTimeout(() => LS.set('cache', cache), 400); };
let blocked = LS.get('blocked', {});      // key -> {artist,title}
let yearFix = LS.get('yearFix', {});      // key -> year
let customCards = LS.get('customCards', {}); // card# -> year
let history = LS.get('history', []);      // keys played (cross-game)
let game = LS.get('game', null);          // {played:[keys], count}

const GENRES = ['Pop', 'Rock', 'Country', 'Hip-Hop/Rap', 'R&B/Soul', 'Dance', 'Electronic', 'Alternative', 'Singer/Songwriter', 'Soundtrack', 'Jazz', 'Blues', 'Reggae', 'Latin', 'Christian', 'Folk', 'Metal', 'Oldies'];

/* ---------------- data ---------------- */
let CARDS = {}, DECK = 'aaaa0023', BILLBOARD = {};
async function loadData() {
  const [c, b] = await Promise.all([fetch('data/cards.json').then(r => r.json()), fetch('data/billboard.json').then(r => r.json())]);
  CARDS = c.cards; DECK = c.deck; BILLBOARD = b;
}
function cardInfo(n) {
  if (customCards[n]) return { year: +customCards[n] };
  const c = CARDS[n];
  if (!c || c.missing) return null;
  return c;
}

/* ---------------- text matching ---------------- */
function deaccent(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function normTitle(s) {
  s = deaccent(String(s).toLowerCase());
  s = s.replace(/\s[-–]\s.*(remaster|version|mix|edit|mono|stereo|live|single|re-?record).*$/, '');
  s = s.replace(/\((?:feat|ft|with)[^)]*\)|\[(?:feat|ft|with)[^\]]*\]/g, '');
  s = s.replace(/\((?:[^)]*(remaster|version|mono|stereo|single|edit|radio|mix|from|theme))[^)]*\)/g, '');
  s = s.replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\b(the|a)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return s;
}
function bareTitle(s) { return normTitle(String(s).replace(/\([^)]*\)|\[[^\]]*\]/g, '')); }
function primaryArtist(a) { return String(a).replace(/\s*[([](?:feat|ft|with)[^)\]]*[)\]]/gi, '').split(/\s+(?:feat\.?|ft\.?|featuring|with|x|&|and|,)\s+|,\s*/i)[0]; }
function artistTokens(a) {
  return new Set(deaccent(String(a).toLowerCase()).replace(/&/g, ' ').replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(t => t && !['the', 'and', 'feat', 'ft', 'featuring', 'with', 'his', 'her', 'band', 'x'].includes(t)));
}
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const q = [i]; for (let j = 1; j <= n; j++) q[j] = Math.min(p[j] + 1, q[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = q; }
  return p[n];
}
function sim(a, b) { if (!a || !b) return 0; return 1 - lev(a, b) / Math.max(a.length, b.length); }
function titleMatch(want, got) {
  const a = normTitle(want), b = normTitle(got);
  if (a === b || sim(a, b) >= 0.85) return true;
  const a2 = bareTitle(want), b2 = bareTitle(got);
  return a2 && b2 && (a2 === b2 || sim(a2, b2) >= 0.88);
}
function artistMatch(want, got) {
  const A = artistTokens(primaryArtist(want)), B = artistTokens(got);
  if (!A.size || !B.size) return false;
  let hit = 0; A.forEach(t => { if (B.has(t)) hit++; else for (const u of B) if (t.length > 3 && sim(t, u) >= 0.8) { hit++; break; } });
  return hit / A.size >= 0.5;
}
const BAD_VERSION = /\b(live|karaoke|instrumental|acoustic|remix|demo|cover|tribute|re-?recorded|rerecorded|piano version|lullaby|8-bit|sped up|slowed)\b/i;
const BAD_ARTIST = /karaoke|tribute|cover|originally performed|in the style of|lullaby|sound-?alike|party hits|vitamin string/i;
function songKey(artist, title) { return artistTokensKey(artist) + '|' + normTitle(title); }
function artistTokensKey(a) { return [...artistTokens(primaryArtist(a))].join(' '); }

/* ---------------- providers ---------------- */
// Apple = MusicKit (full songs, needs developer token + Apple Music sign-in)
// Preview = public iTunes catalog (30-second previews, no token) — used until a token is added.
const Apple = {
  music: null, ready: false, storefront: 'us',
  async init(token) {
    if (!token) return false;
    if (!window.MusicKit) {
      await new Promise((res, rej) => {
        document.addEventListener('musickitloaded', res, { once: true });
        const s = document.createElement('script');
        s.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
        s.async = true; s.setAttribute('data-web-components', '');
        s.onerror = () => rej(new Error('Could not load Apple Music'));
        document.head.appendChild(s);
        setTimeout(() => window.MusicKit ? res() : 0, 8000);
      });
    }
    await MusicKit.configure({ developerToken: token, app: { name: 'Year Game', build: '1.0.0' } });
    this.music = MusicKit.getInstance();
    this.storefront = this.music.storefrontId || 'us';
    this.ready = true;
    return true;
  },
  get authorized() { return !!(this.music && this.music.isAuthorized); },
  async authorize() { await this.music.authorize(); this.storefront = this.music.storefrontId || 'us'; },
  async api(path, params) { const r = await this.music.api.music(path, params); return r.data; },
  toVersion(s) {
    const a = s.attributes || {};
    return {
      id: s.id, title: a.name, artist: a.artistName, album: a.albumName || '',
      year: a.releaseDate ? +a.releaseDate.slice(0, 4) : null,
      rating: a.contentRating || 'none', // 'explicit' | 'clean' | 'none'
      genres: (a.genreNames || []).filter(g => g !== 'Music'),
      art: a.artwork ? a.artwork.url.replace('{w}', 600).replace('{h}', 600) : '',
      duration: (a.durationInMillis || 0) / 1000,
      preview: a.previews && a.previews[0] ? a.previews[0].url : '',
    };
  },
  async search(term) {
    const d = await this.api(`/v1/catalog/${this.storefront}/search`, { term, types: 'songs', limit: 25 });
    const songs = (d.results && d.results.songs && d.results.songs.data) || [];
    return songs.map(s => this.toVersion(s));
  },
  async playlistTracks(url) {
    const m = String(url).match(/(pl\.[A-Za-z0-9.\-_]+)/);
    if (!m) throw new Error('That doesn\u2019t look like an Apple Music playlist link');
    const id = m[1];
    const sf = (String(url).match(/music\.apple\.com\/([a-z]{2})\//) || [])[1] || this.storefront;
    const meta = await this.api(`/v1/catalog/${sf}/playlists/${id}`, {});
    const name = meta.data && meta.data[0] && meta.data[0].attributes ? meta.data[0].attributes.name : 'Playlist';
    let out = [], next = `/v1/catalog/${sf}/playlists/${id}/tracks`, guard = 0;
    while (next && guard++ < 40) {
      const d = await this.api(next, next.includes('?') ? {} : { limit: 100 });
      (d.data || []).filter(t => t.type === 'songs').forEach(t => out.push(this.toVersion(t)));
      next = d.next || null;
    }
    return { name, tracks: out };
  },
  async play(v, start) {
    const m = this.music;
    await m.setQueue({ song: v.id, startPlaying: false });
    await m.play();
    if (start > 0) await m.seekToTime(start);
  },
  async stop() { try { await this.music.pause(); } catch (e) { } },
};

const Preview = {
  audio: null, lastCall: 0,
  jsonp(url) {
    return new Promise((res, rej) => {
      const cb = 'yg' + Math.random().toString(36).slice(2);
      const s = document.createElement('script');
      const t = setTimeout(() => { cleanup(); rej(new Error('timeout')); }, 9000);
      function cleanup() { clearTimeout(t); delete window[cb]; s.remove(); }
      window[cb] = d => { cleanup(); res(d); };
      s.onerror = () => { cleanup(); rej(new Error('network')); };
      s.src = url + '&callback=' + cb;
      document.head.appendChild(s);
    });
  },
  async search(term) {
    const wait = 2600 - (Date.now() - this.lastCall); // public catalog allows ~20 lookups/minute
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    this.lastCall = Date.now();
    const d = await this.jsonp('https://itunes.apple.com/search?media=music&entity=song&limit=25&country=US&term=' + encodeURIComponent(term));
    return (d.results || []).map(r => ({
      id: String(r.trackId), title: r.trackName, artist: r.artistName, album: r.collectionName || '',
      year: r.releaseDate ? +r.releaseDate.slice(0, 4) : null,
      rating: r.trackExplicitness === 'explicit' ? 'explicit' : r.trackExplicitness === 'cleaned' ? 'clean' : 'none',
      genres: r.primaryGenreName ? [r.primaryGenreName] : [],
      art: r.artworkUrl100 ? r.artworkUrl100.replace('100x100', '600x600') : '',
      duration: 30, preview: r.previewUrl || '', fullDuration: (r.trackTimeMillis || 0) / 1000,
    }));
  },
  async play(v, start) {
    if (!v.preview) throw new Error('no preview');
    const a = this.audio;
    a.src = v.preview; a.currentTime = 0;
    await new Promise((res, rej) => { a.oncanplay = res; a.onerror = () => rej(new Error('preview failed')); a.load(); });
    a.currentTime = Math.max(0, Math.min(start, 25));
    await a.play();
  },
  async stop() { if (this.audio) this.audio.pause(); },
};
const P = () => (Apple.ready && Apple.authorized ? Apple : Preview);
const usingApple = () => P() === Apple;

/* ---------------- song resolution ---------------- */
// Finds the playable, non-explicit version of a song and its original release year.
// opts.cardYear: trust this year (card songs). opts.chartYear: Billboard year-end chart year (sanity bound).
async function resolveSong(artist, title, opts = {}) {
  const key = songKey(artist, title);
  const provider = usingApple() ? 'a' : 'p';
  const c = cache[key];
  if (c && c.p === provider) return c;
  let versions;
  try { versions = await P().search(`${bareTitle(title) || title} ${primaryArtist(artist)}`); }
  catch (e) { return { fail: 'lookup', key }; }
  const matches = versions.filter(v => titleMatch(title, v.title) && artistMatch(artist, v.artist)
    && !BAD_ARTIST.test(v.artist) && (!BAD_VERSION.test(v.title + ' ' + v.album) || BAD_VERSION.test(title)));
  let out;
  if (/\*/.test(title)) out = { fail: 'explicit' };
  else if (!matches.length) out = { fail: 'notfound' };
  else {
    const anyExplicit = matches.some(v => v.rating === 'explicit');
    const clean = matches.filter(v => v.rating === 'clean');
    let pool;
    if (anyExplicit) pool = clean;              // explicit exists: only a version Apple marks as edited/clean is safe
    else pool = matches.filter(v => v.rating !== 'explicit');
    if (!usingApple()) pool = pool.filter(v => v.preview);
    if (!pool.length) out = { fail: anyExplicit ? 'explicit' : 'unplayable' };
    else {
      const years = matches.map(v => v.year).filter(y => y && y > 1899);
      let year = years.length ? Math.min(...years) : null;
      if (opts.cardYear) year = opts.cardYear;
      else if (opts.chartYear && (!year || year > opts.chartYear || year < opts.chartYear - 3)) year = opts.chartYear;
      const v = pool[0];
      const genres = [...new Set(matches.flatMap(m => m.genres))];
      out = { id: v.id, title: v.title, artist: v.artist, year, art: v.art, genres, duration: v.fullDuration || v.duration, preview: v.preview };
    }
  }
  out.p = provider; out.key = key;
  cache[key] = out; saveCache();
  return out;
}

/* ---------------- picking ---------------- */
function playedSet() { return new Set([...(game ? game.played : []), ...(S.repeat === 'forever' ? history : [])]); }
function genreOk(info) {
  if (!S.genres.length) return true;
  return (info.genres || []).some(g => S.genres.some(s => g.toLowerCase().includes(s.toLowerCase().split('/')[0])));
}
function candidates(source, year) {
  const list = [];
  if (source === 'cards') {
    for (const [n, c] of Object.entries(CARDS)) if (c.year === year && c.title) list.push({ artist: c.artist, title: c.title, cardYear: year, src: 'cards' });
  } else if (source === 'billboard') {
    for (const y of [year, year + 1]) (BILLBOARD[y] || []).forEach(([artist, title]) => list.push({ artist, title, chartYear: y, src: 'billboard' }));
  } else if (source === 'playlists') {
    sources.playlists.filter(p => !S.enabledPlaylists || S.enabledPlaylists.includes(p.id))
      .forEach(p => p.tracks.forEach(t => list.push({ artist: t.artist, title: t.title, knownYear: t.year, src: 'playlists' })));
  } else if (source === 'packs') {
    sources.packs.filter(p => S.enabledPacks.includes(p.id))
      .forEach(p => p.tracks.forEach(t => list.push({ artist: t.artist, title: t.title, knownYear: t.year, src: 'packs' })));
  }
  const played = playedSet();
  const seen = new Set();
  return list.filter(c => {
    const k = songKey(c.artist, c.title);
    if (seen.has(k) || played.has(k) || blocked[k]) return false;
    seen.add(k);
    const fixed = yearFix[k];
    if (fixed != null) return +fixed === year;
    if (c.knownYear != null) return c.knownYear === year;
    const cached = cache[k];
    if (cached && cached.year && !cached.fail) return cached.year === year;
    return true;
  });
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function pickSong(cardNum, year, status) {
  const pools = {};
  for (const s of ['cards', 'billboard', 'playlists', 'packs']) if ((S.mix[s] || 0) > 0) pools[s] = shuffle(candidates(s, year));
  let tries = 0; const maxTries = usingApple() ? 30 : 8;
  while (tries < maxTries) {
    const live = Object.keys(pools).filter(s => pools[s].length);
    if (!live.length) break;
    const total = live.reduce((t, s) => t + S.mix[s], 0);
    let r = Math.random() * total, src = live[0];
    for (const s of live) { r -= S.mix[s]; if (r <= 0) { src = s; break; } }
    const cand = pools[src].shift();
    tries++;
    status && status(tries > 1 ? 'Finding a clean song from ' + year + '…' : 'Finding a song…');
    const info = await resolveSong(cand.artist, cand.title, cand);
    if (info.fail) continue;
    const y = yearFix[info.key] != null ? +yearFix[info.key] : info.year;
    if (y !== year) continue;
    if (!genreOk(info)) continue;
    return Object.assign({}, info, { year: y, src: cand.src });
  }
  // Fallback: the scanned card's own song
  const c = CARDS[cardNum];
  if (c && c.title) {
    const info = await resolveSong(c.artist, c.title, { cardYear: c.year });
    if (!info.fail) return Object.assign({}, info, { year: c.year, src: 'cards', fallback: true });
  }
  return null;
}

/* ---------------- UI helpers ---------------- */
const $ = id => document.getElementById(id);
let screenStack = ['home'];
function go(name) {
  if (name === 'back') { screenStack.pop(); name = screenStack[screenStack.length - 1] || 'home'; }
  else if (screenStack[screenStack.length - 1] !== name) screenStack.push(name);
  if (name === 'home') screenStack = ['home'];
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
  if (name === 'scan') startCamera(); else stopCamera();
  if (name === 'settings') renderSettings();
  if (name === 'home') renderHome();
  window.scrollTo(0, 0);
}
let toastTimer;
function toast(msg, ms = 2800) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms); }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ---------------- camera / QR ---------------- */
let stream = null, scanTimer = null, scanBusy = false, tickN = 0;
async function startCamera() {
  $('cam-msg').textContent = 'Point the camera at a card\u2019s QR code';
  $('scan-count').textContent = game ? `Card ${game.count + 1}` : '';
  if (stream) return loopScan();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
    const v = $('video'); v.srcObject = stream; await v.play();
    loopScan();
  } catch (e) {
    $('cam-msg').textContent = 'Camera unavailable — type the card number below';
  }
}
function stopCamera() {
  clearTimeout(scanTimer);
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
}
function loopScan() {
  clearTimeout(scanTimer);
  const v = $('video'), c = $('canvas');
  const tick = () => {
    if (!stream || scanBusy) return;
    if (v.readyState >= 2 && window.jsQR && v.videoWidth) {
      // Alternate: centre of the frame (where the guide box is) and the whole picture.
      // Hitster codes are white-on-black and surrounded by coloured rings, so the centre crop reads best.
      tickN++;
      const crop = tickN % 3 === 0 ? 0 : 0.2;
      const vw = v.videoWidth, vh = v.videoHeight;
      const sx = vw * crop, sy = vh * crop, sw = vw * (1 - 2 * crop), sh = vh * (1 - 2 * crop);
      const w = crop ? 480 : 640, h = Math.round(w * sh / sw);
      c.width = w; c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      const code = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
      if (code && code.data) { onScan(code.data); return; }
    }
    scanTimer = setTimeout(tick, 160);
  };
  tick();
}
function parseCard(text) {
  const t = String(text).trim();
  const m = t.match(/hitstergame\.com\/([a-z-]+)\/([a-z0-9]+)\/(\d+)/i);
  if (m) return { deck: m[2].toLowerCase(), num: parseInt(m[3], 10), raw: t };
  if (/^\d{1,4}$/.test(t)) return { deck: DECK, num: parseInt(t, 10), raw: t };
  return { deck: null, num: null, raw: t };
}
function onScan(text) {
  if (navigator.vibrate) navigator.vibrate(60);
  const p = parseCard(text);
  if (p.deck !== DECK || !p.num) return showMissing(p);
  const info = cardInfo(p.num);
  if (!info) return showMissing(p);
  playCard(p.num, info.year);
}

/* ---------------- game flow ---------------- */
let current = null, clipTimer = null, progTimer = null;
function newGame() {
  game = { played: [], count: 0, started: Date.now() };
  LS.set('game', game);
  unlockAudio();
  go('scan');
}
function silentWav() {
  const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, str) => [...str].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
function unlockAudio() {
  if (!Preview.audio) { Preview.audio = new Audio(); Preview.audio.playsInline = true; }
  // iOS needs one sound started from a tap before later code can play audio
  const a = Preview.audio;
  a.src = silentWav();
  a.play().catch(() => { });
}
async function playCard(num, year) {
  go('play');
  $('play-card').textContent = `Card #${num}`;
  $('disc').classList.remove('playing');
  $('btn-reveal').disabled = true; $('btn-replay').disabled = true; $('btn-more').disabled = true;
  $('btn-skip').hidden = true; $('btn-tap-play').hidden = true;
  $('prog').style.width = '0';
  current = { num, year, song: null };
  const song = await pickSong(num, year, m => $('play-msg').textContent = m);
  if (!song) {
    $('play-msg').textContent = `No playable clean song found for ${year}.`;
    $('btn-reveal').disabled = false;
    current.song = { year, title: '(no song)', artist: '', art: '' };
    return;
  }
  current.song = song;
  markPlayed(song.key);
  current.clipLen = S.clipMin + Math.random() * Math.max(0, S.clipMax - S.clipMin);
  current.start = startPoint(song, current.clipLen);
  await playClip(current.clipLen);
  $('btn-reveal').disabled = false;
}
function markPlayed(key) {
  if (!game) game = { played: [], count: 0 };
  if (!game.played.includes(key)) game.played.push(key);
  game.count++;
  LS.set('game', game);
  if (!history.includes(key)) { history.push(key); LS.set('history', history); }
}
function startPoint(song, len) {
  if (!usingApple()) {
    if (S.startMode === 'random') return Math.random() * Math.max(0, 29 - len);
    return 0; // previews are already a highlight clip
  }
  const d = song.duration || 180;
  if (S.startMode === 'beginning') return 0;
  if (S.startMode === 'intro') return Math.min(20, Math.max(0, d - len - 5));
  return Math.max(0, Math.min(d - len - 3, d * (0.15 + Math.random() * 0.45)));
}
async function playClip(len, from) {
  clearTimeout(clipTimer); clearInterval(progTimer);
  const start = from != null ? from : current.start;
  $('play-msg').textContent = 'Listen…';
  try {
    await P().play(current.song, start);
  } catch (e) {
    if (String(e && e.name).includes('NotAllowed')) {
      $('play-msg').textContent = 'Tap to play'; $('btn-tap-play').hidden = false;
      $('btn-tap-play').onclick = () => { $('btn-tap-play').hidden = true; playClip(len, from); };
      return;
    }
    $('play-msg').textContent = 'That song wouldn\u2019t play.'; $('btn-skip').hidden = false;
    return;
  }
  $('disc').classList.add('playing');
  $('btn-replay').disabled = false; $('btn-more').disabled = false;
  const t0 = Date.now();
  progTimer = setInterval(() => { $('prog').style.width = Math.min(100, (Date.now() - t0) / (len * 10)) + '%'; }, 100);
  clipTimer = setTimeout(stopClip, len * 1000);
  current.playedTo = start + len;
}
function stopClip() {
  clearTimeout(clipTimer); clearInterval(progTimer);
  P().stop();
  $('disc').classList.remove('playing');
  $('play-msg').textContent = 'Make your guesses, then reveal.';
}
function reveal() {
  stopClip();
  const s = current.song;
  $('rev-card').textContent = `Card #${current.num}`;
  $('rev-year').textContent = s.year;
  $('rev-title').textContent = s.title;
  $('rev-artist').textContent = s.artist;
  const img = $('rev-art');
  if (s.art) { img.src = s.art; img.hidden = false; } else img.hidden = true;
  $('fix-year').value = '';
  document.querySelector('.fix').open = false;
  go('reveal');
}

/* ---------------- missing / unknown cards ---------------- */
let missingCard = null;
function showMissing(p) {
  missingCard = p;
  stopCamera();
  if (p.num && p.deck === DECK) $('missing-detail').textContent = `Card #${p.num} isn\u2019t in the list yet. Type the year printed on the card to add it.`;
  else if (p.deck) $('missing-detail').textContent = `This card is from a different Hitster deck (${p.deck}). Type its year to add it anyway.`;
  else $('missing-detail').textContent = 'That QR code isn\u2019t a Hitster card.';
  $('missing-year').value = '';
  go('missing');
}

/* ---------------- settings render ---------------- */
const MIX_LABELS = { cards: 'Original card songs', billboard: 'Billboard Year-End Hot 100', playlists: "Friends' playlists", packs: 'Genre packs' };
function renderSettings() {
  const total = Object.values(S.mix).reduce((a, b) => a + b, 0) || 1;
  $('mix').innerHTML = Object.keys(MIX_LABELS).map(k => `
    <div class="mixrow ${S.mix[k] ? '' : 'off'}"><label for="mix-${k}">${MIX_LABELS[k]}</label><span class="pct" id="pct-${k}">${Math.round(100 * S.mix[k] / total)}%</span>
    <input type="range" id="mix-${k}" min="0" max="100" step="5" value="${S.mix[k]}" data-mix="${k}"></div>`).join('');
  $('mix').querySelectorAll('input').forEach(inp => inp.oninput = () => {
    S.mix[inp.dataset.mix] = +inp.value; saveSettings();
    const t = Object.values(S.mix).reduce((a, b) => a + b, 0) || 1;
    Object.keys(MIX_LABELS).forEach(k => { $('pct-' + k).textContent = Math.round(100 * S.mix[k] / t) + '%'; $('mix-' + k).parentElement.classList.toggle('off', !S.mix[k]); });
  });
  $('clip-min').value = S.clipMin; $('clip-max').value = S.clipMax;
  $('start-mode').value = S.startMode;
  document.querySelectorAll('input[name=repeat]').forEach(r => r.checked = r.value === S.repeat);
  $('history-info').textContent = `${history.length} songs in play history.`;
  $('genres').innerHTML = GENRES.map(g => `<button class="chip ${S.genres.includes(g) ? 'on' : ''}" data-g="${esc(g)}">${esc(g)}</button>`).join('');
  $('genres').querySelectorAll('.chip').forEach(b => b.onclick = () => {
    const g = b.dataset.g; S.genres = S.genres.includes(g) ? S.genres.filter(x => x !== g) : [...S.genres, g]; saveSettings(); b.classList.toggle('on');
  });
  renderSources();
  renderAppleStatus();
  const total2 = Object.values(CARDS).filter(c => !c.missing).length + Object.keys(customCards).length;
  const missing = Object.entries(CARDS).filter(([n, c]) => c.missing && !customCards[n]).map(([n]) => n);
  const noSong = Object.values(CARDS).filter(c => !c.missing && !c.title).length;
  $('cards-info').textContent = `${total2} cards loaded. Missing: ${missing.length ? missing.join(', ') : 'none'}. ${noSong} cards have no original song name yet.`;
  $('custom-cards').innerHTML = Object.entries(customCards).map(([n, y]) => `<div class="item"><span>Card #${n} → ${y}</span><button class="btn small" data-delcard="${n}">Remove</button></div>`).join('');
  $('custom-cards').querySelectorAll('[data-delcard]').forEach(b => b.onclick = () => { delete customCards[b.dataset.delcard]; LS.set('customCards', customCards); renderSettings(); });
  const bl = Object.entries(blocked);
  $('blocked').innerHTML = bl.length ? bl.map(([k, v]) => `<div class="item"><span>${esc(v.title)} <small>${esc(v.artist)}</small></span><button class="btn small" data-unblock="${esc(k)}">Unblock</button></div>`).join('') : '<p class="hint">None.</p>';
  $('blocked').querySelectorAll('[data-unblock]').forEach(b => b.onclick = () => { delete blocked[b.dataset.unblock]; LS.set('blocked', blocked); renderSettings(); });
}
function renderSources() {
  $('pl-list').innerHTML = sources.playlists.map(p => {
    const on = !S.enabledPlaylists || S.enabledPlaylists.includes(p.id);
    return `<div class="item"><label class="radio"><input class="toggle" type="checkbox" data-pl="${p.id}" ${on ? 'checked' : ''}> ${esc(p.name)} <small>${p.tracks.length} songs</small></label><button class="btn small" data-delpl="${p.id}">Remove</button></div>`;
  }).join('') || '<p class="hint">No playlists yet.</p>';
  $('pl-list').querySelectorAll('[data-pl]').forEach(cb => cb.onchange = () => {
    const ids = S.enabledPlaylists || sources.playlists.map(p => p.id);
    S.enabledPlaylists = cb.checked ? [...new Set([...ids, cb.dataset.pl])] : ids.filter(i => i !== cb.dataset.pl); saveSettings();
  });
  $('pl-list').querySelectorAll('[data-delpl]').forEach(b => b.onclick = () => { sources.playlists = sources.playlists.filter(p => p.id !== b.dataset.delpl); saveSources(); renderSources(); });
  $('pack-list').innerHTML = sources.packs.map(p => `<div class="item"><label class="radio"><input class="toggle" type="checkbox" data-pack="${p.id}" ${S.enabledPacks.includes(p.id) ? 'checked' : ''}> ${esc(p.name)} <small>${p.tracks.length} songs</small></label><button class="btn small" data-delpack="${p.id}">Remove</button></div>`).join('') || '<p class="hint">No packs yet.</p>';
  $('pack-list').querySelectorAll('[data-pack]').forEach(cb => cb.onchange = () => {
    S.enabledPacks = cb.checked ? [...new Set([...S.enabledPacks, cb.dataset.pack])] : S.enabledPacks.filter(i => i !== cb.dataset.pack); saveSettings();
  });
  $('pack-list').querySelectorAll('[data-delpack]').forEach(b => b.onclick = () => { sources.packs = sources.packs.filter(p => p.id !== b.dataset.delpack); S.enabledPacks = S.enabledPacks.filter(i => i !== b.dataset.delpack); saveSources(); saveSettings(); renderSources(); });
}
function tokenExpiry(tok) {
  try { const p = JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); return p.exp ? new Date(p.exp * 1000) : null; } catch (e) { return null; }
}
function renderAppleStatus() {
  const tok = LS.get('token', '');
  $('token').value = tok;
  let msg;
  if (!tok) msg = 'No developer token yet — songs play as 30-second previews. Playlists and genre packs need the token.';
  else if (!Apple.ready) msg = 'Token saved, Apple Music not connected yet.';
  else if (!Apple.authorized) msg = 'Connected. Sign in to Apple Music to play full songs.';
  else msg = 'Signed in — full songs on.';
  const exp = tok && tokenExpiry(tok);
  if (exp) { const days = Math.round((exp - Date.now()) / 864e5); msg += days < 0 ? ' Token EXPIRED — make a new one.' : ` Token expires in ${days} days.`; }
  $('am-status').textContent = msg;
}
function renderHome() {
  $('btn-continue').hidden = !(game && game.count);
  const tok = LS.get('token', '');
  $('home-status').textContent = usingApple() ? 'Apple Music: full songs' : tok ? 'Apple Music connected — sign in under Settings for full songs' : 'Preview mode: 30-second clips (add Apple Music token in Settings)';
}

/* ---------------- importing playlists ---------------- */
async function importTracks(urls, label) {
  if (!Apple.ready) throw new Error('Add your Apple Music developer token first');
  let all = [], names = [];
  for (const u of urls) { const r = await Apple.playlistTracks(u); all.push(...r.tracks); names.push(r.name); }
  const out = [], seen = new Set();
  let i = 0;
  for (const t of all) {
    i++; toast(`${label}: checking years ${i}/${all.length}`, 1500);
    const k = songKey(t.artist, t.title); if (seen.has(k)) continue; seen.add(k);
    const info = await resolveSong(t.artist, t.title, {});
    if (info.fail || !info.year) continue;
    out.push({ artist: t.artist, title: t.title, year: info.year });
    await new Promise(r => setTimeout(r, 120));
  }
  return { names, tracks: out, skipped: all.length - out.length };
}

/* ---------------- wire up ---------------- */
function bind() {
  document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) { stopClip(); go(g.dataset.go); } });
  $('btn-new').onclick = newGame;
  $('btn-continue').onclick = () => { unlockAudio(); go('scan'); };
  $('btn-settings').onclick = () => go('settings');
  $('manual').onsubmit = e => { e.preventDefault(); const v = $('manual-num').value.trim(); if (v) { $('manual-num').value = ''; unlockAudio(); onScan(v); } };
  $('btn-reveal').onclick = reveal;
  $('btn-replay').onclick = () => playClip(current.clipLen);
  $('btn-more').onclick = () => playClip(10, current.playedTo || current.start);
  $('btn-skip').onclick = () => { if (current.song && current.song.key) { cache[current.song.key] = { fail: 'unplayable', p: usingApple() ? 'a' : 'p', key: current.song.key }; saveCache(); } playCard(current.num, current.year); };
  $('btn-next').onclick = () => go('scan');
  $('btn-replay2').onclick = () => { go('play'); playClip(current.clipLen); };
  $('btn-flag').onclick = () => {
    const s = current.song; if (!s || !s.key) return;
    blocked[s.key] = { artist: s.artist, title: s.title }; LS.set('blocked', blocked); toast('Blocked — it won\u2019t play again');
  };
  $('btn-fix-year').onclick = () => {
    const y = parseInt($('fix-year').value, 10), s = current.song;
    if (!s || !s.key || !(y > 1899 && y < 2100)) return toast('Enter a 4-digit year');
    yearFix[s.key] = y; LS.set('yearFix', yearFix); $('rev-year').textContent = y; toast('Year saved for this song');
  };
  $('btn-add-card').onclick = () => {
    const y = parseInt($('missing-year').value, 10);
    if (!missingCard || !missingCard.num || !(y > 1899 && y < 2100)) return toast('Enter the 4-digit year from the card');
    customCards[missingCard.num] = y; LS.set('customCards', customCards);
    toast(`Card #${missingCard.num} added as ${y}`);
    playCard(missingCard.num, y);
  };
  $('clip-min').onchange = () => { S.clipMin = Math.max(3, +$('clip-min').value || 10); if (S.clipMax < S.clipMin) S.clipMax = S.clipMin; saveSettings(); renderSettings(); };
  $('clip-max').onchange = () => { S.clipMax = Math.max(S.clipMin, +$('clip-max').value || 20); saveSettings(); renderSettings(); };
  $('start-mode').onchange = () => { S.startMode = $('start-mode').value; saveSettings(); };
  document.querySelectorAll('input[name=repeat]').forEach(r => r.onchange = () => { S.repeat = r.value; saveSettings(); });
  $('btn-reset-history').onclick = () => { if (confirm('Forget every song played so far?')) { history = []; LS.set('history', history); if (game) { game.played = []; LS.set('game', game); } renderSettings(); toast('History cleared'); } };
  $('btn-save-token').onclick = async () => {
    const t = $('token').value.trim(); LS.set('token', t);
    try { await Apple.init(t); toast('Apple Music connected'); } catch (e) { toast('Token didn\u2019t work: ' + (e.message || e)); }
    renderAppleStatus();
  };
  $('btn-signin').onclick = async () => {
    try { if (!Apple.ready) await Apple.init(LS.get('token', '')); await Apple.authorize(); cache = {}; LS.set('cache', cache); toast('Signed in to Apple Music'); }
    catch (e) { toast('Sign-in failed: ' + (e.message || e)); }
    renderAppleStatus();
  };
  $('btn-add-pl').onclick = async () => {
    const url = $('pl-url').value.trim(); if (!url) return;
    const btn = $('btn-add-pl'); btn.disabled = true;
    try {
      const r = await importTracks([url], 'Playlist');
      const p = { id: 'pl' + Date.now(), name: $('pl-name').value.trim() || r.names[0], urls: [url], tracks: r.tracks };
      sources.playlists.push(p); saveSources();
      if (S.enabledPlaylists) { S.enabledPlaylists.push(p.id); saveSettings(); }
      $('pl-url').value = ''; $('pl-name').value = '';
      toast(`Added ${r.tracks.length} songs${r.skipped ? ` (${r.skipped} skipped: explicit, duplicate or not found)` : ''}`, 4000);
    } catch (e) { toast(e.message || String(e), 4000); }
    btn.disabled = false; renderSources();
  };
  $('btn-add-pack').onclick = async () => {
    const urls = $('pack-urls').value.split(/\s+/).filter(u => u.includes('music.apple.com'));
    const name = $('pack-name').value.trim();
    if (!name || !urls.length) return toast('Give the pack a name and at least one playlist link');
    const btn = $('btn-add-pack'); btn.disabled = true;
    try {
      const r = await importTracks(urls, name);
      const p = { id: 'pk' + Date.now(), name, urls, tracks: r.tracks };
      sources.packs.push(p); S.enabledPacks.push(p.id); saveSources(); saveSettings();
      $('pack-urls').value = ''; $('pack-name').value = '';
      toast(`${name}: ${r.tracks.length} songs added`, 4000);
    } catch (e) { toast(e.message || String(e), 4000); }
    btn.disabled = false; renderSources();
  };
  $('btn-export').onclick = () => {
    const data = { v: 1, settings: S, sources, blocked, yearFix, customCards, history };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    a.download = 'year-game-backup.json'; a.click();
  };
  $('import-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.settings) { S = Object.assign({}, DEFAULTS, d.settings); saveSettings(); }
      if (d.sources) { sources = d.sources; saveSources(); }
      if (d.blocked) { blocked = d.blocked; LS.set('blocked', blocked); }
      if (d.yearFix) { yearFix = d.yearFix; LS.set('yearFix', yearFix); }
      if (d.customCards) { customCards = d.customCards; LS.set('customCards', customCards); }
      if (d.history) { history = d.history; LS.set('history', history); }
      toast('Backup restored'); renderSettings();
    } catch (err) { toast('That file isn\u2019t a Year Game backup'); }
  };
}

(async function main() {
  bind();
  try { await loadData(); } catch (e) { $('home-status').textContent = 'Could not load card data.'; return; }
  const tok = LS.get('token', '');
  if (tok) { try { await Apple.init(tok); } catch (e) { /* shown in settings */ } }
  renderHome();
})();

// exposed for testing
window.YG = { parseCard, titleMatch, artistMatch, songKey, candidates, resolveSong, pickSong, cardInfo, normTitle, get S() { return S; }, Preview, Apple };
