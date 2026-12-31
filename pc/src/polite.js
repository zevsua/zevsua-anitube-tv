// How often the program may ask anitube. A site that is asked too often closes the door for the whole address of the home.
'use strict';

const LEVELS = [30, 60, 180, 360]; // minutes of silence after a refusal, each next one longer
const SLOW = /^\/mylists\/[^/]+\/\w+\/page\/|[?&]mod=profile\b/; // long lists and profiles are read one by one, with pauses

class Polite {
  /** gap: ms between two slow pages; most: pages a minute altogether */
  constructor({ gap = 1000, most = 50, who = 'Сайт не пускає з твоєї інтернет-адреси', now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    Object.assign(this, { gap, most, who, now, wait, until: 0, level: 0, strikes: 0, times: [], line: Promise.resolve(), last: 0 });
  }

  check() {
    if (this.now() >= this.until) return;
    const at = new Date(this.until).toLocaleTimeString('uk', { hour: '2-digit', minute: '2-digit' });
    throw new Error(`${this.who}. Програма не турбує його до ${at}`);
  }

  /** ask() => a response with a status */
  async run(path, ask) {
    this.check();
    if (SLOW.test(path)) {
      const turn = this.line.then(async () => {
        const rest = this.last + this.gap - this.now();
        if (rest > 0) await this.wait(rest);
        this.last = this.now();
      });
      this.line = turn;
      await turn;
    }
    for (;;) {
      const t = this.now();
      this.times = this.times.filter((x) => t - x < 60e3);
      if (this.times.length < this.most) break;
      await this.wait(this.times[0] + 60e3 - t + 5);
    }
    this.check(); // the door may have closed while this one was waiting
    this.times.push(this.now());
    const r = await ask();
    this.saw(r.status);
    if (r.status === 403 || r.status === 429) this.check(); // say plainly that we are not let in
    return r;
  }

  saw(status) {
    if (status === 403 || status === 429) {
      // one page may be closed for its own reasons, two in a row are about us
      if (++this.strikes < 2 && status !== 429) return;
      if (this.now() < this.until) return; // several were on the way together
      this.until = this.now() + LEVELS[Math.min(this.level++, LEVELS.length - 1)] * 60e3;
      this.strikes = 1; // after the silence one refusal is enough
    } else if (status < 400) { this.strikes = 0; this.level = 0; this.until = 0; }
  }

  /** the owner asks to try right now, for example the address is another one already */
  again() { this.until = 0; }
}
module.exports = Polite;
