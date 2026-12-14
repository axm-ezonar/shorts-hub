/* Shorts Hub — a personal hub for TikTok, Instagram and YouTube short videos.
   Plays each platform's official embed. No scraping, no unofficial endpoints. */

'use strict';

const STORE = {
  items: 'shortsHub.items.v1',
  settings: 'shortsHub.settings.v1',
  feed: 'shortsHub.feed.v1',
};

const FEED_CACHE_MS = 6 * 60 * 60 * 1000; // keep the daily YouTube quota healthy

const TOPICS = [
  { id: 'trending', label: 'Trending', q: '#shorts' },
  { id: 'gaming', label: 'Gaming', q: '#shorts gaming' },
  { id: 'music', label: 'Music', q: '#shorts music' },
  { id: 'football', label: 'Football', q: '#shorts football' },
  { id: 'tech', label: 'Tech', q: '#shorts tech' },
  { id: 'funny', label: 'Funny', q: '#shorts funny' },
  { id: 'food', label: 'Food', q: '#shorts food' },
];

const PLATFORM = {
  tiktok: { name: 'TikTok', cls: 'badge--tiktok' },
  instagram: { name: 'Instagram', cls: 'badge--instagram' },
  youtube: { name: 'YouTube', cls: 'badge--youtube' },
};

const state = {
  items: load(STORE.items, []),
  settings: Object.assign({ apiKey: '', region: 'EG', topic: 'trending' }, load(STORE.settings, {})),
  tab: 'library',
  query: '',
  sort: 'newest',
  tag: '',
  playingId: null,
  feed: { status: 'idle', items: [], error: '', at: 0 },
};

let deferredInstall = null;

/* ------------------------------ storage ------------------------------ */

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    toast('Storage is full or blocked on this browser.');
  }
}

function saveItems() {
  save(STORE.items, state.items);
}

function saveSettings() {
  save(STORE.settings, state.settings);
}

/* ------------------------------ helpers ------------------------------ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 2600);
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + 'm ago';
  const hours = Math.round(mins / 60);
  if (hours < 24) return hours + 'h ago';
  const days = Math.round(hours / 24);
  if (days < 30) return days + 'd ago';
  return new Date(ts).toLocaleDateString();
}

function uid() {
  return 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* --------------------------- link parsing --------------------------- */

function parseLink(raw) {
  const text = String(raw || '').trim();
  if (!text) return { error: 'Paste a link first.' };

  const match = text.match(/https?:\/\/[^\s]+/i);
  let candidate = match ? match[0] : text;
  if (!/^https?:\/\//i.test(candidate)) candidate = 'https://' + candidate;

  let url;
  try {
    url = new URL(candidate);
  } catch (err) {
    return { error: "That doesn't look like a link." };
  }

  const host = url.hostname.replace(/^www\./i, '').toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  /* ---- TikTok ---- */
  if (/(^|\.)tiktok\.com$/.test(host)) {
    let id = null;
    const at = parts.indexOf('video');
    if (at > -1 && /^\d{6,}$/.test(parts[at + 1] || '')) id = parts[at + 1];
    if (!id) {
      const photo = parts.indexOf('photo');
      if (photo > -1 && /^\d{6,}$/.test(parts[photo + 1] || '')) id = parts[photo + 1];
    }
    if (!id) {
      return {
        platform: 'tiktok',
        id: null,
        url: url.href,
        note: 'TikTok short links (vm./vt.) need to be opened once in TikTok to get the full /video/ link.',
      };
    }
    return {
      platform: 'tiktok',
      id,
      url: 'https://www.tiktok.com/@i/video/' + id,
      title: 'TikTok video ' + id,
    };
  }

  /* ---- Instagram ---- */
  if (/(^|\.)instagram\.com$/.test(host) || /(^|\.)instagr\.am$/.test(host)) {
    const kinds = ['reel', 'reels', 'p', 'tv'];
    let kind = null;
    let code = null;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (kinds.indexOf(parts[i]) > -1 && /^[A-Za-z0-9_-]{5,}$/.test(parts[i + 1])) {
        kind = parts[i];
        code = parts[i + 1];
        break;
      }
    }
    if (!code) {
      return {
        platform: 'instagram',
        id: null,
        url: url.href,
        note: 'That Instagram link has no post code, so it cannot be embedded.',
      };
    }
    const path = kind === 'p' || kind === 'tv' ? kind : 'reel';
    return {
      platform: 'instagram',
      id: code,
      url: 'https://www.instagram.com/' + path + '/' + code + '/',
      title: 'Instagram ' + (path === 'reel' ? 'reel' : 'post') + ' ' + code,
    };
  }

  /* ---- YouTube ---- */
  if (/(^|\.)youtube\.com$/.test(host) || /(^|\.)youtu\.be$/.test(host) || /(^|\.)youtube-nocookie\.com$/.test(host)) {
    let id = null;
    if (host === 'youtu.be') {
      id = parts[0] || null;
    } else if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v') {
      id = parts[1] || null;
    } else {
      id = url.searchParams.get('v');
    }
    if (!id || !/^[A-Za-z0-9_-]{6,}$/.test(id)) {
      return { error: 'That YouTube link has no video id.' };
    }
    return {
      platform: 'youtube',
      id,
      url: 'https://www.youtube.com/shorts/' + id,
      title: 'YouTube video ' + id,
    };
  }

  return { error: 'Only TikTok, Instagram and YouTube links work here.' };
}

/* --------------------------- saved list --------------------------- */

function addFromLink(raw, opts = {}) {
  const parsed = parseLink(raw);
  if (parsed.error) {
    hint(parsed.error, 'error');
    return null;
  }

  const dup = state.items.find((it) => it.platform === parsed.platform && it.videoId && it.videoId === parsed.id);
  if (dup) {
    hint('Already in your library.', 'ok');
    state.query = '';
    $('#searchInput').value = '';
    state.tag = '';
    render();
    scrollToItem(dup.id);
    return dup;
  }

  const item = {
    id: uid(),
    platform: parsed.platform,
    videoId: parsed.id,
    url: parsed.url,
    title: opts.title || parsed.title || PLATFORM[parsed.platform].name + ' video',
    tags: [],
    addedAt: Date.now(),
  };

  state.items.unshift(item);
  saveItems();
  hint(
    parsed.note
      ? 'Saved, but ' + parsed.note
      : 'Saved from ' + PLATFORM[parsed.platform].name + '.',
    parsed.note ? 'error' : 'ok'
  );
  state.query = '';
  $('#searchInput').value = '';
  state.tag = '';
  render();
  scrollToItem(item.id);
  return item;
}

function scrollToItem(id) {
  const el = document.querySelector('[data-id="' + id + '"]');
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function removeItem(id) {
  const item = state.items.find((it) => it.id === id);
  state.items = state.items.filter((it) => it.id !== id);
  if (state.playingId === id) state.playingId = null;
  saveItems();
  render();
  toast(item ? 'Removed from library' : 'Removed');
}

function hint(message, kind) {
  const el = $('#addHint');
  el.textContent = message || '';
  el.className = 'hint' + (kind ? ' is-' + kind : '');
}

/* --------------------------- rendering --------------------------- */

function visibleItems() {
  let list = state.items.slice();
  const q = state.query.trim().toLowerCase();
  if (q) {
    list = list.filter((it) =>
      (it.title || '').toLowerCase().includes(q) ||
      (it.url || '').toLowerCase().includes(q) ||
      (it.tags || []).some((t) => t.toLowerCase().includes(q)) ||
      PLATFORM[it.platform].name.toLowerCase().includes(q)
    );
  }
  if (state.tag) list = list.filter((it) => (it.tags || []).includes(state.tag));

  const sorters = {
    newest: (a, b) => b.addedAt - a.addedAt,
    oldest: (a, b) => a.addedAt - b.addedAt,
    title: (a, b) => (a.title || '').localeCompare(b.title || ''),
    platform: (a, b) => a.platform.localeCompare(b.platform) || b.addedAt - a.addedAt,
  };
  return list.sort(sorters[state.sort] || sorters.newest);
}

function renderLibrary() {
  const list = $('#savedList');
  const items = visibleItems();
  $('#libCount').textContent = String(state.items.length);

  const allTags = Array.from(new Set(state.items.flatMap((it) => it.tags || []))).sort();
  const tagBox = $('#tagFilters');
  if (allTags.length) {
    tagBox.hidden = false;
    tagBox.innerHTML = ['<button class="chip' + (state.tag ? '' : ' is-on') + '" data-tag="">All</button>']
      .concat(allTags.map((t) => '<button class="chip' + (state.tag === t ? ' is-on' : '') + '" data-tag="' + esc(t) + '">#' + esc(t) + '</button>'))
      .join('');
  } else {
    tagBox.hidden = true;
    tagBox.innerHTML = '';
  }

  const isEmpty = state.items.length === 0;
  $('#emptyState').hidden = !isEmpty;
  list.innerHTML = '';

  if (isEmpty) return;

  if (!items.length) {
    list.innerHTML = '<div class="feed-status">No saved video matches that search.</div>';
    return;
  }

  items.forEach((item) => list.appendChild(cardEl(item)));
}

function cardEl(item) {
  const meta = PLATFORM[item.platform] || { name: item.platform, cls: '' };
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.id = item.id;
  const playing = state.playingId === item.id;

  card.innerHTML =
    '<div class="card-top">' +
      '<span class="badge ' + meta.cls + '">' + esc(meta.name) + '</span>' +
      '<span class="card-meta">' + esc(timeAgo(item.addedAt)) + '</span>' +
    '</div>' +
    '<h3 class="card-title">' + esc(item.title) + '</h3>' +
    '<p class="card-url">' + esc(item.url) + '</p>' +
    ((item.tags || []).length
      ? '<div class="tags">' + item.tags.map((t) => '<span class="tag">#' + esc(t) + '</span>').join('') + '</div>'
      : '') +
    '<div class="card-actions">' +
      '<button class="ghost' + (playing ? ' is-on' : '') + '" data-act="play">' + (playing ? 'Close' : 'Play') + '</button>' +
      '<button class="ghost" data-act="tag">Tag</button>' +
      '<button class="ghost" data-act="share">Share</button>' +
      '<button class="ghost danger" data-act="remove">Remove</button>' +
    '</div>' +
    '<div class="player-slot"></div>';

  if (playing) {
    card.querySelector('.player-slot').appendChild(playerEl(item));
  }

  card.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'play') {
      state.playingId = state.playingId === item.id ? null : item.id;
      render();
      if (state.playingId) scrollToItem(item.id);
    } else if (act === 'remove') {
      removeItem(item.id);
    } else if (act === 'share') {
      shareItem(item);
    } else if (act === 'tag') {
      editTags(item);
    }
  });

  return card;
}

function editTags(item) {
  const card = document.querySelector('[data-id="' + item.id + '"]');
  if (!card) return;
  const old = card.querySelector('.tag-editor');
  if (old) { old.remove(); return; }

  const box = document.createElement('form');
  box.className = 'tag-editor';
  box.style.cssText = 'display:flex;gap:8px;margin-top:10px;';
  box.innerHTML =
    '<input class="tag-input" style="flex:1;min-width:0;padding:9px 11px;border-radius:11px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#f4f4f7;font:inherit;font-size:13.5px" ' +
    'placeholder="tags, comma separated" value="' + esc((item.tags || []).join(', ')) + '">' +
    '<button class="primary" type="submit" style="padding:9px 14px">Save</button>';

  box.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = box.querySelector('.tag-input').value;
    item.tags = raw.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean).slice(0, 8);
    saveItems();
    render();
    toast('Tags updated');
  });

  card.appendChild(box);
  box.querySelector('.tag-input').focus();
}

async function shareItem(item) {
  const payload = { title: item.title, text: item.title, url: item.url };
  if (navigator.share) {
    try {
      await navigator.share(payload);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(item.url);
    toast('Link copied');
  } catch (err) {
    toast(item.url);
  }
}

/* --------------------------- players --------------------------- */

function playerEl(item) {
  const wrap = document.createElement('div');
  wrap.className = 'player player--' + item.platform;

  if (!item.videoId) {
    wrap.appendChild(fallbackEl(item, 'This link has no video id, so it cannot be embedded.'));
    return wrap;
  }

  if (item.platform === 'youtube') {
    const frame = document.createElement('iframe');
    frame.src = 'https://www.youtube.com/embed/' + encodeURIComponent(item.videoId) + '?playsinline=1&rel=0&modestbranding=1';
    frame.title = item.title;
    frame.loading = 'lazy';
    frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    frame.allowFullscreen = true;
    frame.style.cssText = 'width:100%;aspect-ratio:9/16;height:auto;border:0;display:block;max-width:100%;';
    wrap.appendChild(frame);
    return wrap;
  }

  if (item.platform === 'tiktok') {
    /* TikTok's own Embed Player (developers.tiktok.com/docs/en/embed-player). */
    const frame = document.createElement('iframe');
    frame.src = 'https://www.tiktok.com/player/v1/' + encodeURIComponent(item.videoId) + '?description=1&music_info=1&rel=0';
    frame.title = item.title;
    frame.loading = 'lazy';
    frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share';
    frame.allowFullscreen = true;
    frame.style.cssText = 'width:100%;aspect-ratio:9/16;height:auto;border:0;display:block;max-width:100%;';
    wrap.appendChild(frame);

    const note = document.createElement('p');
    note.className = 'embed-note';
    note.innerHTML = 'TikTok decides whether it plays inline. If it shows a “Watch now” button, open it in ' +
      '<a href="' + esc(item.url) + '" target="_blank" rel="noopener noreferrer">TikTok</a>.';

    const holder = document.createElement('div');
    holder.appendChild(wrap);
    holder.appendChild(note);
    return holder;
  }

  if (item.platform === 'instagram') {
    const quote = document.createElement('blockquote');
    quote.className = 'instagram-media';
    quote.setAttribute('data-instgrm-permalink', item.url);
    quote.setAttribute('data-instgrm-version', '14');
    quote.style.width = '100%';
    quote.style.margin = '0';
    quote.innerHTML = '<a target="_blank" rel="noopener noreferrer" href="' + esc(item.url) + '">Watch on Instagram</a>';
    wrap.appendChild(quote);
    loadInstagramEmbed().then(() => {
      if (window.instgrm && window.instgrm.Embeds) window.instgrm.Embeds.process();
    });
    watchForEmbed(wrap, item);
    return wrap;
  }

  wrap.appendChild(fallbackEl(item, 'This link cannot be embedded.'));
  return wrap;
}

let instagramEmbedPromise = null;
function loadInstagramEmbed() {
  if (window.instgrm && window.instgrm.Embeds) return Promise.resolve();
  if (instagramEmbedPromise) return instagramEmbedPromise;
  instagramEmbedPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://www.instagram.com/embed.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => resolve();
    document.body.appendChild(script);
    setTimeout(resolve, 6000);
  });
  return instagramEmbedPromise;
}

/* If the platform embed does not turn into an iframe, say so plainly. */
function watchForEmbed(wrap, item) {
  const started = Date.now();
  const timer = setInterval(() => {
    if (!document.body.contains(wrap)) { clearInterval(timer); return; }
    const frame = wrap.querySelector('iframe');
    if (frame && frame.getBoundingClientRect().height > 100) { clearInterval(timer); return; }
    if (Date.now() - started > 9000) {
      clearInterval(timer);
      wrap.innerHTML = '';
      wrap.appendChild(fallbackEl(item, 'The ' + PLATFORM[item.platform].name + ' embed did not load here. It may be blocked on this network.'));
    }
  }, 700);
}

function fallbackEl(item, message) {
  const box = document.createElement('div');
  box.className = 'player-fallback';
  const note = document.createElement('p');
  note.textContent = message;
  const link = document.createElement('a');
  link.className = 'ghost';
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open in ' + PLATFORM[item.platform].name;
  link.style.textDecoration = 'none';
  link.style.display = 'inline-block';
  box.appendChild(note);
  box.appendChild(link);
  return box;
}

/* --------------------------- discover feed --------------------------- */

function currentTopic() {
  return TOPICS.find((t) => t.id === state.settings.topic) || TOPICS[0];
}

function renderTopics() {
  const box = $('#topicChips');
  box.innerHTML = TOPICS.map((t) =>
    '<button class="chip' + (t.id === currentTopic().id ? ' is-on' : '') + '" data-topic="' + t.id + '">' + esc(t.label) + '</button>'
  ).join('');
}

function setFeedStatus(html) {
  const el = $('#feedStatus');
  if (!html) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.innerHTML = html;
}

async function loadFeed(force) {
  const topic = currentTopic();
  const cache = load(STORE.feed, null);
  const cacheFresh = cache && cache.topic === topic.id && Date.now() - cache.at < FEED_CACHE_MS;

  if (!force && cacheFresh) {
    state.feed = { status: 'ready', items: cache.items, error: '', at: cache.at };
    renderFeed();
    return;
  }

  const key = (state.settings.apiKey || '').trim();
  if (!key) {
    state.feed = { status: 'nokey', items: [], error: '', at: 0 };
    renderFeed();
    return;
  }

  state.feed = { status: 'loading', items: [], error: '', at: 0 };
  renderFeed();

  try {
    const region = state.settings.region || 'EG';
    const searchUrl = 'https://www.googleapis.com/youtube/v3/search'
      + '?part=snippet&type=video&videoDuration=short&order=viewCount&maxResults=25'
      + '&regionCode=' + encodeURIComponent(region)
      + '&relevanceLanguage=en'
      + '&q=' + encodeURIComponent(topic.q)
      + '&key=' + encodeURIComponent(key);

    const searchRes = await fetch(searchUrl);
    if (!searchRes.ok) throw new Error(await youtubeError(searchRes));
    const searchData = await searchRes.json();
    const hits = (searchData.items || []).filter((it) => it.id && it.id.videoId);
    if (!hits.length) throw new Error('YouTube returned no videos for this topic.');

    const ids = hits.map((it) => it.id.videoId).join(',');
    const detailUrl = 'https://www.googleapis.com/youtube/v3/videos'
      + '?part=contentDetails,statistics&id=' + ids
      + '&key=' + encodeURIComponent(key);
    const detailRes = await fetch(detailUrl);
    if (!detailRes.ok) throw new Error(await youtubeError(detailRes));
    const detailData = await detailRes.json();
    const durations = {};
    (detailData.items || []).forEach((v) => {
      durations[v.id] = { seconds: isoDurationToSeconds(v.contentDetails && v.contentDetails.duration), views: v.statistics && Number(v.statistics.viewCount) };
    });

    const items = hits.map((it) => {
      const id = it.id.videoId;
      const extra = durations[id] || {};
      return {
        videoId: id,
        title: (it.snippet && it.snippet.title) || 'YouTube video',
        channel: (it.snippet && it.snippet.channelTitle) || '',
        thumb: (it.snippet && it.snippet.thumbnails && (it.snippet.thumbnails.medium || it.snippet.thumbnails.default) && (it.snippet.thumbnails.medium || it.snippet.thumbnails.default).url) || '',
        seconds: extra.seconds || 0,
        views: extra.views || 0,
        url: 'https://www.youtube.com/shorts/' + id,
      };
    }).filter((v) => v.seconds > 0 && v.seconds <= 181); // Shorts run up to 3 minutes

    if (!items.length) throw new Error('No Shorts came back for this topic. Try another one.');

    save(STORE.feed, { topic: topic.id, at: Date.now(), items });
    state.feed = { status: 'ready', items, error: '', at: Date.now() };
    renderFeed();
  } catch (err) {
    state.feed = { status: 'error', items: [], error: err.message || 'Could not load the feed.', at: 0 };
    renderFeed();
  }
}

async function youtubeError(res) {
  let detail = '';
  try {
    const body = await res.json();
    detail = body && body.error && body.error.message ? body.error.message : '';
  } catch (err) { /* ignore */ }
  if (res.status === 400) return detail || 'YouTube rejected the API key. Check it in Settings.';
  if (res.status === 403) return detail || 'YouTube quota or key restriction blocked this request.';
  return detail || ('YouTube API error ' + res.status);
}

function isoDurationToSeconds(iso) {
  if (!iso) return 0;
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return 0;
  return (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(m[4] || 0);
}

function formatViews(n) {
  if (!n) return '';
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B views';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M views';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K views';
  return n + ' views';
}

function renderFeed() {
  const list = $('#feedList');
  const feed = state.feed;
  list.innerHTML = '';

  if (feed.status === 'nokey') {
    setFeedStatus(
      '<strong>Add a free YouTube API key to turn this on.</strong><br>' +
      'The Discover feed uses the official YouTube Data API (10,000 free units a day). ' +
      'Open Settings, paste a key from console.cloud.google.com, and it loads here. ' +
      'Your saved links work without it.'
    );
    $('#feedNote').textContent = 'Needs a YouTube Data API key';
    return;
  }

  if (feed.status === 'loading') {
    setFeedStatus('Loading Shorts from YouTube…');
    return;
  }

  if (feed.status === 'error') {
    setFeedStatus('<strong>Could not load the feed.</strong><br>' + esc(feed.error) + '<br>You can still save and play links.');
    $('#feedNote').textContent = 'Official YouTube Data API';
    return;
  }

  if (feed.status === 'idle') {
    setFeedStatus('Loading Shorts from YouTube…');
    return;
  }

  setFeedStatus('');
  $('#feedNote').textContent = 'Official YouTube Data API · updated ' + timeAgo(feed.at);

  feed.items.forEach((video) => {
    const card = document.createElement('article');
    card.className = 'feed-card';
    const saved = state.items.some((it) => it.platform === 'youtube' && it.videoId === video.videoId);
    card.innerHTML =
      (video.thumb ? '<img src="' + esc(video.thumb) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '') +
      '<div class="feed-body">' +
        '<span class="badge badge--youtube">YouTube</span>' +
        '<h3 class="feed-title">' + esc(video.title) + '</h3>' +
        '<p class="feed-sub">' + esc(video.channel) + (video.views ? ' · ' + formatViews(video.views) : '') + '</p>' +
        '<div class="feed-actions">' +
          '<button class="ghost small" data-feed-act="play">Play</button>' +
          '<button class="ghost small' + (saved ? ' is-on' : '') + '" data-feed-act="save">' + (saved ? 'Saved' : 'Save') + '</button>' +
        '</div>' +
        '<div class="player-slot"></div>' +
      '</div>';

    card.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-feed-act]');
      if (!btn) return;
      if (btn.dataset.feedAct === 'save') {
        const created = addFromLink(video.url, { title: video.title });
        if (created) {
          state.playingId = null;
          renderFeed();
          toast('Saved to your library');
        }
      } else if (btn.dataset.feedAct === 'play') {
        const slot = card.querySelector('.player-slot');
        if (slot.childElementCount) {
          slot.innerHTML = '';
          btn.textContent = 'Play';
          return;
        }
        const wrap = document.createElement('div');
        wrap.className = 'player player--yt';
        const frame = document.createElement('iframe');
        frame.src = 'https://www.youtube.com/embed/' + encodeURIComponent(video.videoId) + '?playsinline=1&rel=0&modestbranding=1';
        frame.title = video.title;
        frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
        frame.allowFullscreen = true;
        frame.style.cssText = 'width:100%;aspect-ratio:9/16;height:auto;border:0;display:block;max-width:100%;';
        wrap.appendChild(frame);
        slot.appendChild(wrap);
        btn.textContent = 'Close';
      }
    });

    list.appendChild(card);
  });
}

/* --------------------------- tabs & sheet --------------------------- */

function setTab(tab) {
  state.tab = tab;
  $$('.tab').forEach((btn) => {
    const on = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('#view-library').hidden = tab !== 'library';
  $('#view-discover').hidden = tab !== 'discover';
  if (tab === 'discover') {
    renderTopics();
    if (state.feed.status === 'idle') loadFeed(false);
    else renderFeed();
  }
}

function openSheet() {
  $('#sheetBackdrop').hidden = false;
  $('#settingsSheet').hidden = false;
  $('#apiKeyInput').value = state.settings.apiKey || '';
  $('#regionSelect').value = state.settings.region || 'EG';
  $('#storageNote').textContent = state.items.length + ' video' + (state.items.length === 1 ? '' : 's') + ' saved on this device.';
  $('#keyStatus').textContent = state.settings.apiKey ? 'A key is saved on this device.' : '';
}

function closeSheet() {
  $('#sheetBackdrop').hidden = true;
  $('#settingsSheet').hidden = true;
}

/* --------------------------- wiring --------------------------- */

function render() {
  renderLibrary();
  if (state.tab === 'discover') renderFeed();
}

function boot() {
  $('#addForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const value = $('#linkInput').value;
    if (addFromLink(value)) $('#linkInput').value = '';
  });

  $('#searchInput').addEventListener('input', (ev) => {
    state.query = ev.target.value;
    renderLibrary();
  });

  $('#sortSelect').addEventListener('change', (ev) => {
    state.sort = ev.target.value;
    renderLibrary();
  });

  $('#tagFilters').addEventListener('click', (ev) => {
    const chip = ev.target.closest('button[data-tag]');
    if (!chip) return;
    state.tag = chip.dataset.tag;
    renderLibrary();
  });

  $$('.tab').forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.tab)));

  $('#settingsBtn').addEventListener('click', openSheet);
  $('#closeSettings').addEventListener('click', closeSheet);
  $('#sheetBackdrop').addEventListener('click', closeSheet);

  $('#saveKey').addEventListener('click', () => {
    state.settings.apiKey = $('#apiKeyInput').value.trim();
    state.settings.region = $('#regionSelect').value;
    saveSettings();
    localStorage.removeItem(STORE.feed);
    state.feed = { status: 'idle', items: [], error: '', at: 0 };
    $('#keyStatus').textContent = state.settings.apiKey ? 'Saved. Discover will use it now.' : 'Key cleared.';
    toast(state.settings.apiKey ? 'API key saved' : 'API key cleared');
  });

  $('#clearAll').addEventListener('click', () => {
    if (!state.items.length) { toast('Nothing saved yet'); return; }
    if (!window.confirm('Remove all ' + state.items.length + ' saved videos from this device?')) return;
    state.items = [];
    state.playingId = null;
    saveItems();
    render();
    closeSheet();
    toast('Library cleared');
  });

  $('#exportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.items, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'shorts-hub-library.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  $('#refreshFeed').addEventListener('click', () => loadFeed(true));

  $('#topicChips').addEventListener('click', (ev) => {
    const chip = ev.target.closest('button[data-topic]');
    if (!chip) return;
    state.settings.topic = chip.dataset.topic;
    saveSettings();
    renderTopics();
    loadFeed(true);
  });

  $$('.empty-actions [data-demo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const demos = {
        tiktok: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
        instagram: 'https://www.instagram.com/reel/C0bF0FqL0Xy/',
        youtube: 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      };
      $('#linkInput').value = demos[btn.dataset.demo] || '';
      $('#linkInput').focus();
    });
  });

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    deferredInstall = ev;
    $('#installBtn').hidden = false;
  });

  $('#installBtn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice;
    deferredInstall = null;
    $('#installBtn').hidden = true;
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  /* Shared from another app (PWA share target) or opened with ?url= */
  const params = new URLSearchParams(location.search);
  const shared = params.get('url') || params.get('text') || '';
  if (shared) {
    const created = addFromLink(shared);
    if (created) {
      hint('Added from share.', 'ok');
      history.replaceState({}, '', location.pathname);
    }
  }

  render();
}

document.addEventListener('DOMContentLoaded', boot);
