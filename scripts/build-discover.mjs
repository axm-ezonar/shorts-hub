/**
 * Builds discover.json from YouTube's public channel RSS feeds.
 * No API key, no quota, no sign-in. Run by .github/workflows/discover.yml every 6 hours,
 * or by hand: node scripts/build-discover.mjs
 */
import { readFile, writeFile } from 'node:fs/promises';

const ROOT = new URL('../', import.meta.url);
const PER_CHANNEL = 15;   // YouTube's feed returns the latest 15 uploads per channel
const MAX_ITEMS = 90;     // what the app will show at most

const channels = JSON.parse(await readFile(new URL('channels.json', ROOT), 'utf8'));
if (!Array.isArray(channels) || !channels.length) {
  console.error('channels.json is empty');
  process.exit(1);
}

const decode = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
   .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function parseEntries(xml, channel) {
  const out = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = entryRe.exec(xml))) {
    const body = m[1];
    const id = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(body);
    const title = /<title>([^<]*)<\/title>/.exec(body);
    const published = /<published>([^<]+)<\/published>/.exec(body);
    const thumb = /<media:thumbnail[^>]*url="([^"]+)"/.exec(body);
    if (!id) continue;
    const publishedMs = published ? Date.parse(published[1]) : 0;
    out.push({
      videoId: id[1],
      title: title ? decode(title[1]) : 'YouTube video',
      channel: channel.name,
      channelId: channel.id,
      handle: channel.handle || null,
      published: published ? published[1] : null,
      publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
      thumbnail: thumb ? decode(thumb[1]) : 'https://i.ytimg.com/vi/' + id[1] + '/hqdefault.jpg',
      url: 'https://www.youtube.com/shorts/' + id[1],
    });
  }
  return out.slice(0, PER_CHANNEL);
}

const all = [];
const failures = [];

for (const channel of channels) {
  const feed = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(channel.id);
  try {
    const res = await fetch(feed, {
      headers: { 'user-agent': 'shorts-hub-feed/1.0 (+https://github.com/axm-ezonar/shorts-hub)' },
    });
    if (!res.ok) {
      failures.push(`${channel.name}: HTTP ${res.status}`);
      console.error(`skip ${channel.name}: HTTP ${res.status}`);
      continue;
    }
    const xml = await res.text();
    const entries = parseEntries(xml, channel);
    if (!entries.length) {
      failures.push(`${channel.name}: no entries in feed`);
      console.error(`skip ${channel.name}: no entries in feed`);
      continue;
    }
    console.log(`${channel.name}: ${entries.length} videos`);
    all.push(...entries);
  } catch (err) {
    failures.push(`${channel.name}: ${err.message}`);
    console.error(`skip ${channel.name}: ${err.message}`);
  }
}

if (!all.length) {
  console.error('No feed items collected. Failures: ' + failures.join('; '));
  process.exit(1);
}

all.sort((a, b) => b.publishedMs - a.publishedMs);

// Give every channel a few slots first so a busy channel cannot crowd the rest out,
// then fill the remaining room with the newest videos overall.
const perChannel = 4;
const byChannel = new Map();
for (const item of all) {
  if (!byChannel.has(item.channelId)) byChannel.set(item.channelId, []);
  byChannel.get(item.channelId).push(item);
}
const picked = [];
const seen = new Set();
for (const list of byChannel.values()) {
  for (const item of list.slice(0, perChannel)) {
    if (seen.has(item.videoId)) continue;
    seen.add(item.videoId);
    picked.push(item);
  }
}
const counts = new Map();
picked.forEach((i) => counts.set(i.channelId, (counts.get(i.channelId) || 0) + 1));
const perChannelCap = 8;
for (const item of all) {
  if (picked.length >= MAX_ITEMS) break;
  if (seen.has(item.videoId)) continue;
  const used = counts.get(item.channelId) || 0;
  if (used >= perChannelCap) continue;
  seen.add(item.videoId);
  counts.set(item.channelId, used + 1);
  picked.push(item);
}
picked.sort((a, b) => b.publishedMs - a.publishedMs);
const items = picked.slice(0, MAX_ITEMS).map(({ publishedMs, ...rest }) => rest);

// Drop videos the owner has blocked from being embedded (sports leagues do this a lot).
// oEmbed answers 401 for those. If the check itself is unavailable, keep everything.
async function embeddable(videoId) {
  try {
    const res = await fetch('https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + videoId), { method: 'GET' });
    return res.status !== 401 && res.status !== 403;
  } catch (err) {
    return true;
  }
}

let embedFailures = 0;
let filtered = items;
if (items.length) {
  const flags = new Array(items.length).fill(true);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const i = cursor++;
      flags[i] = await embeddable(items[i].videoId);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const kept = items.filter((_, i) => flags[i]);
  const dropped = items.length - kept.length;
  if (kept.length >= Math.max(3, items.length * 0.4)) {
    filtered = kept;
    embedFailures = dropped;
    console.log(`embed check: kept ${kept.length}, dropped ${dropped} that block embedding`);
  } else {
    console.warn(`embed check looked wrong (kept ${kept.length}/${items.length}); keeping everything`);
  }
}

const payload = {
  generatedAt: new Date().toISOString(),
  source: 'YouTube public channel RSS feeds',
  channels: channels.map((c) => c.name),
  itemCount: filtered.length,
  failures,
  embedBlocked: embedFailures,
  items: filtered,
};

await writeFile(new URL('discover.json', ROOT), JSON.stringify(payload, null, 1) + '\n');
console.log(`wrote discover.json with ${filtered.length} videos from ${channels.length - failures.length}/${channels.length} channels`);
