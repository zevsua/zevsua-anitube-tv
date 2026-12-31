// Which title of Mikai is this one of anitube, and how the answers of Mikai are read.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Match = require('../src/ui/match.js');
const Mikai = require('../src/ui/mikai.js');
const { Store, hash } = require('../src/store.js');

const T = (mikai, ua, original, year, episodes, format = 'tv', english = '') => ({ ids: { mikai }, titles: { ua, original, english }, year, episodes, format });
const index = new Match.Index([
  T(1, 'Сворд Арт Онлайн / Мистецтво Меча Онлайн (1 сезон)', 'Sword Art Online', 2012, 25), T(2, 'Сворд Арт Онлайн / Мистецтво Меча Онлайн (2 сезон)', 'Sword Art Online II', 2014, 24),
  T(3, 'Монолог травниці', 'Kusuriya no Hitorigoto', 2023, 24), T(4, 'Монолог травниці 2', 'Kusuriya no Hitorigoto 2nd Season', 2025, 24), T(5, 'Монолог травниці - 3 сезон', 'Kusuriya no Hitorigoto 3rd Season', 2026, 12),
  T(6, 'Небесне Благословення', 'Tian Guan Ci Fu', undefined, 11, 'ona'), T(7, 'Благословення небожителів 2', 'Tian Guan Ci Fu 2', 2023, 12, 'ona'),
  T(8, 'Форма голосу', 'Koe no Katachi', 2016, 1, 'movie'), T(9, 'Берсерк', 'Berserk', 1997, 25), T(10, 'Берсерк', 'Berserk', 2016, 12),
  T(11, 'Сворд Арт Онлайн: Війна. Частина 1', 'SAO War', 2019, 12), T(12, 'Сворд Арт Онлайн: Війна. Частина 2', 'SAO War Part 2', 2020, 11),
  T(13, "Синя в'язниця", 'Blue Lock', 2022, 24), T(14, "Синя в'язниця - 2 сезон", 'Blue Lock vs. U-20 Japan', 2024, 14)
]);
const look = (title, more = {}) => Match.look({ title, ...more }, index);

test('зіставлення за українською назвою і сезоном', () => {
  assert.equal(look('Сворд Арт Онлайн / Мистецтво Меча Онлайн (1 сезон)').id, 1);
  assert.equal(look('Мистецтво Меча Онлайн (2 сезон) + OVA').id, 2);
  assert.equal(look('Монолог травниці (1 сезон)').id, 3);
  assert.equal(look('Монолог травниці, 2 сезон').id, 4);
  assert.equal(look('Монолог травниці (Сезон 3)').id, 5);
  assert.equal(look('Синя вʼязниця (2 сезон)').id, 14);
  assert.equal(look('Сворд Арт Онлайн: Війна. Частина 2').id, 12);
  assert.equal(look('Монолог травниці (4 сезон)').id, undefined);
  assert.equal(look('Такого немає').id, undefined);
});
test('за оригінальною назвою, роком і кількістю серій', () => {
  // the second season is called like the first one on the site: it must not be taken for it
  assert.equal(look('Благословення небожителів').id, undefined);
  assert.deepEqual(look('Благословення небожителів', { orig: 'Tian Guan Ci Fu (TV-1)', year: 2020, episodes: 11 }), { id: 6, by: 'orig' });
  assert.deepEqual(look('Берсерк').maybe.sort(), [10, 9]);
  assert.equal(look('Берсерк', { year: 2016 }).id, 10);
  assert.equal(look('Мовчазний голос', { orig: 'Koe no Katachi', year: 2016, episodes: 1 }).id, 8);
  assert.equal(look('Інше', { orig: 'Koe no Katachi', year: 2005 }).id, undefined);
});

test('озвучки, плеєри і серії з відповіді Mikai', () => {
  const s = Mikai.sources([
    { id: 't_1:sub', kind: 'sub', teams: [{ name: 'Рідний Голос' }], episodes: [{ number: 1, label: '1', sources: [{ provider: 'moon', embedUrl: 'https://moonanime.art/iframe/a/' }] }] },
    { id: 't_2:voice', kind: 'voice', teams: [{ name: 'A' }, { name: 'B' }], episodes: [
      { number: 2, label: '2', sources: [{ provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/2' }] },
      { number: 1, label: '1', sources: [{ provider: 'moon', embedUrl: 'https://moonanime.art/iframe/b/' }, { provider: 'ashdi', embedUrl: 'https://ashdi.vip/vod/1' }, { provider: 'x', embedUrl: 'javascript:alert(1)' }] }] }
  ]);
  assert.deepEqual(s.map((x) => [x.kind, x.studio, x.player, x.episodes.map((e) => e.name)]), [
    ['Озвучення', 'A + B', 'Ashdi', ['1 серія', '2 серія']], ['Озвучення', 'A + B', 'Moon', ['1 серія']], ['Субтитри', 'Рідний Голос', 'Moon', ['1 серія']]]);
});

test('одна частина назви «A / B» спільна для різних аніме: рахується вся назва', () => {
  const ix = new Match.Index([
    T(1, 'Доля/Апокриф', 'Fate/Apocrypha', 2017, 25), T(2, 'Доля/Початок (2 сезон)', 'Fate/Zero 2nd Season', 2012, 12), T(3, 'Доля/дивна Фальшивка', 'Fate/strange Fake', undefined, 13),
    T(4, 'Дитина улюбленця', '[Oshi no Ko]', 2023, 11), T(5, 'Дитина улюбленця / моя зірка / дитя айдола', '[Oshi no Ko] 3rd Season', 2026, 11),
    T(6, 'Шпигун та сім’я', 'SPY×FAMILY', 2022, 12), T(7, "Сім'я шпигуна / Шпигун та сім'я (сезон 1, частина 2)", 'SPY×FAMILY Part 2', 2022, 13)
  ]);
  const l = (title) => Match.look({ title }, ix);
  assert.equal(l('Доля/Початок (2 сезон)').id, 2);
  assert.equal(l('Доля/дивна Фальшивка').id, 3);
  assert.equal(l('Доля/Дівчинка-чарівниця Ілія (2 сезон)').id, undefined);
  assert.equal(l('Дитина улюбленця / Моя зірка (1 сезон)').id, 4);
  assert.equal(l('Дитина улюбленця / Моя зірка (3 сезон)').id, 5);
  assert.equal(l("Сім'я шпигуна / Шпигун та сім'я (сезон 1, частина 1)").id, 6);
  assert.equal(l("Сім'я шпигуна / Шпигун та сім'я (сезон 1, частина 2)").id, 7);
});

test('аніме, якого немає на anitube: йде на проектор, але не на сайт, а знайшовшись, переїжджає під номер сайту', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anitube-')), s = new Store(path.join(dir, 'a.json'));
  s.connect('http://192.168.0.5');
  s.siteLogin('Zevs');
  const U = 'https://mikai.me/anime/684', a = { id: -684, title: 'Нове', url: U, poster: '' }, b = { id: 5, title: 'Є на сайті', url: 'https://anitube.in.ua/5-x.html', poster: '' };
  s.setList(a, 3); s.setList(b, 2); s.addHistory(a, '1 серія', 'https://ashdi.vip/vod/9');
  assert.deepEqual(Object.keys(s.data.sync.pending).sort(), ['h:' + U, 'l:-684', 'l:5']);
  assert.deepEqual(s.sitePending().map((x) => x.id), [5]);
  s.adopt(-684, { id: 54, title: 'Нове', url: 'https://anitube.in.ua/54-x.html' });
  assert.equal(s.data.list[-684], undefined);
  assert.equal(s.data.list[54].status, 3);
  assert.equal(s.data.links[54].m, 684);
  assert.equal(s.data.history['https://anitube.in.ua/54-x.html'].id, 54);
  const p = s.data.sync.pending;
  assert.equal(p['l:-684'].v.status, 0);
  assert.equal(p['h:' + U].v.gone, true);
  assert.equal(p['l:54'].v.status, 3);
  assert.equal(p['s:m54'].v.m, 684);
  assert.deepEqual(s.sitePending().map((x) => x.id).sort(), [5, 54]);
  // the projector does not know yet and adds it once more under the number of Mikai
  s.apply({ k: 'l:-684', t: 9e12, v: { ...a, status: 4, added: 9e12 } });
  s.adoptKnown();
  assert.equal(s.data.list[-684], undefined);
  s.saveNow();
  fs.rmSync(dir, { recursive: true });
});

test('зв\'язки і озвучки між ПК і проектором', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anitube-')), s = new Store(path.join(dir, 'a.json'));
  s.connect('http://192.168.0.5');
  s.link({ 54: { m: 684, by: 'name', p: 'https://images.mikai.me/x.webp' }, 55: { m: 0, by: '' }, 56: { m: 0, by: 'hand' } });
  assert.deepEqual(Object.keys(s.data.sync.pending).sort(), ['s:m54', 's:m56']);
  s.data.sync.pending = {};
  s.link({ 54: { m: 684, by: 'name' } }); // the same again: nothing to tell
  assert.deepEqual(s.data.sync.pending, {});
  assert.equal(s.data.links[54].p, 'https://images.mikai.me/x.webp');
  s.link({ 55: { m: 0, by: 'hand' } }); // "none of these" is an answer too
  assert.deepEqual(Object.keys(s.data.sync.pending), ['s:m55']);
  s.apply({ k: 's:54', t: 5, v: { src: 'Озвучення|Glass Moon|Ashdi' } });
  assert.equal(s.data.dub[54], 'Озвучення|Glass Moon|Ashdi');
  s.apply({ k: 's:54', t: 6, v: { src: '0_1_0_0' } });
  assert.equal(s.data.dub[54], undefined);
  s.apply({ k: 's:m57', t: 6, v: { m: 9, p: '' } });
  assert.equal(s.data.links[57].m, 9);
  s.saveNow();
  fs.rmSync(dir, { recursive: true });
});

test('перед першим запуском 2.0 дані відкладаються окремо, один раз', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anitube-')), f = path.join(dir, 'a.json');
  fs.writeFileSync(f, JSON.stringify({ list: { 5: { id: 5, title: 'A', status: 2 } } }));
  new Store(f).saveNow();
  assert.equal(JSON.parse(fs.readFileSync(f + '.before-2.0')).list[5].title, 'A');
  const s = new Store(f); s.data.list = {}; s.saveNow(); new Store(f).saveNow();
  assert.equal(JSON.parse(fs.readFileSync(f + '.before-2.0')).list[5].title, 'A');
  fs.rmSync(dir, { recursive: true });
});
