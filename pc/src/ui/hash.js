'use strict';
/** Same number as String.hashCode() on the projector and hash() in store.js. */
function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h);
}

/**
 * Loudness. The ear hears ratios, so a straight scale has everything quiet squeezed into its first millimetre.
 * at: where the slider stands, 0..1; the volume of the video is its square.
 */
const Loud = {
  at: (volume) => Math.sqrt(Math.min(1, Math.max(0, volume))),
  volume: (at) => Math.min(1, Math.max(0, at)) ** 2,
  /** one press or one turn of the wheel: 5 %, and 1 % where it is quiet */
  step(volume, dir) {
    const now = Math.round(Loud.at(volume) * 100), by = now < 10 || (now === 10 && dir < 0) ? 1 : 5;
    const next = now + dir * by;
    return Loud.volume(Math.min(100, Math.max(0, now > 10 && dir < 0 ? Math.max(10, next) : next)) / 100);
  },
  text: (volume) => `Гучність ${Math.round(Loud.at(volume) * 100)}%`
};
if (typeof module !== 'undefined') module.exports = { ...(module.exports || {}), Loud };
