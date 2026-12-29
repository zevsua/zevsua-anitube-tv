// Finds the video on the page of a player, so that the program can play it itself.
// Only for players that give the address openly. Fenix and Moon show no ads and keep their own players.
'use strict';

const HOSTS = /^(www\.)?ashdi\.[a-z]{2,6}$/;
const MEDIA = /(^|\.)ashdi\.[a-z]{2,6}$/;

const clean = (s) => s.replace(/\\\//g, '/').replace(/\\u0026/g, '&').trim();
const ok = (u) => /^https?:\/\//.test(u);

/** "url" or "[1080p]url,[720p]url" -> [{name, url}] */
function options(s) {
  if (!s.startsWith('[')) { const url = s.split(' or ')[0].trim(); return ok(url) ? [{ name: '', url }] : []; }
  return [...s.matchAll(/\[([^\]]*)\]([^,[]+)/g)].map((m) => ({ name: m[1].trim(), url: m[2].split(' or ')[0].trim() })).filter((x) => ok(x.url));
}

function parse(html) {
  const get = (k) => { const m = new RegExp(`["']?\\b${k}["']?\\s*:\\s*["']([^"']+)["']`).exec(html); return m ? clean(m[1]) : ''; };
  const videos = options(get('file'));
  if (!videos.length) return null;
  return { videos, subtitles: options(get('subtitle')) };
}

module.exports = { parse, options, HOSTS, MEDIA };
