import assert from 'node:assert/strict';
import test from 'node:test';
import { compileAutomod } from '../src/automod/engine';
import { findForbiddenLink, findLinks } from '../src/automod/links';
import type { AutomodRule, LinksConfig, SpamConfig, WordsConfig } from '../src/automod/rules';
import { countEmoji, countMentions, exceeds, fingerprint, RecentPosts, shareOfCapitals } from '../src/automod/spam';
import { fold } from '../src/automod/text';
import { readConfig } from '../src/automod/validate';
import { readPattern } from '../src/automod/words';

const rule = (kind: AutomodRule['kind'], config: object, more: Partial<AutomodRule> = {}) => ({
  id: kind, name: kind, enabled: true, exempt_role_ids: [], exempt_channel_ids: [], block: true, alert_channel_id: null, timeout_seconds: null,
  message: null, kind, config, ...more
}) as AutomodRule;
const always = () => true;
const words = (list: string[], allowed: string[] = [], check_names = false) => {
  const config: WordsConfig = { words: list, allowed, check_names };
  const automod = compileAutomod([rule('words', config)]);
  return (content: string) => automod.check({ content }, always)[0]?.found ?? null;
};
const spam = (config: Partial<SpamConfig>) => {
  const automod = compileAutomod([rule('spam', { flood: null, repeats: null, mentions: null, emoji: null, lines: null, capitals: null, ...config })]);
  return (content: string) => automod.check({ content }, always).length > 0;
};

test('words are whole words, whatever their case', () => {
  const find = words(['ass', 'bad word', 'Müll']);
  assert.equal(find('What an ASS!'), 'ass');
  assert.equal(find('ass'), 'ass');
  assert.equal(find('first class passes assume'), null);
  assert.equal(find('such a bad\n  word'), 'bad word');
  assert.equal(find('bad sword'), null);
  assert.equal(find('so ein müll'), 'Müll');
  assert.equal(find(''), null);
});

test('a * stands for any letters at one end', () => {
  const find = words(['hate*', '*phobic', '*mid*']);
  assert.equal(find('haters'), 'hate*');
  assert.equal(find('whatever'), null);
  assert.equal(find('xenophobic'), '*phobic');
  assert.equal(find('phobics'), null);
  assert.equal(find('amidst'), '*mid*');
  assert.match(readPattern('a*b') as string, /only be at the start or the end/);
  assert.match(readPattern('*') as string, /too short/);
  assert.match(readPattern('**') as string, /too short/);
});

test('the allow list wins only for what it covers', () => {
  const find = words(['cock*', '*anal*'], ['cocktail*', 'analysis', 'anal beads shop']);
  assert.equal(find('a cocktail and two cocktails, please'), null);
  assert.equal(find('cocktail cock'), 'cock*');
  assert.equal(find('the analysis'), null);
  assert.equal(find('the analysis is anal'), '*anal*');
  assert.equal(find('from the anal beads shop'), null);
});

test('simple tricks do not help', () => {
  const find = words(['idiot', 'asshole', 'fuck', 'scheisse', 'hello']);
  for (const text of [
    'ídïöt', 'іdіоt', 'i\u200bd\u200bi\u200bo\u200bt', '1d10t', '!d!ot', 'i.d.i.o.t', 'i d i o t', 'I - D - I - O - T', 'iiidiooot', 'ｉｄｉｏｔ', '𝕚𝕕𝕚𝕠𝕥', 'id**io**t', 'i|d|i|o|t',
    '🅸🅳🅸🅾🆃', '🇮🇩🇮🇴🇹', '||id||iot', 'i͇̿d̴i͛o͠t', '\u202eidiot'
  ]) assert.equal(find(text), 'idiot', text);
  assert.equal(find('@$$hole'), 'asshole');
  assert.equal(find('a55h0le'), 'asshole');
  assert.equal(find('fuuuuck'), 'fuck');
  assert.equal(find('Scheiße'), 'scheisse');
  assert.equal(find('he110'), 'hello');
  assert.equal(find('helllllo'), 'hello');
  assert.equal(find('so f u c k you'), 'fuck');
});

test('ordinary texts are left alone', () => {
  const find = words(['ass', 'hell', 'tit', 'sex', 'nazi', 'cum']);
  for (const text of [
    'I a m here at 5 pm', 'Shell, title, Essex, class, document', 'Meet at 7:15, room 455', 'a s soon as possible', 'he’ll be there', 'wasser, Hello', 'x = a[5] * s + s;'
  ]) assert.equal(find(text), null, text);
  const id = '0a55a55a-1111-4111-8111-a55a55a55a55';
  assert.equal(words(['*a55*'])(`<@${id}> hi <#${id}>`), null);
  assert.equal(words(['*evil*'])('<@evil>'), '*evil*');
});

test('names are read without spaces', () => {
  const automod = compileAutomod([rule('words', { words: ['idiot'], allowed: [], check_names: true }), rule('words', { words: ['other'], allowed: [], check_names: false })]);
  for (const name of ['idiot', 'BigIdiot', 'idiot123', 'xX_Idiot_Xx', '1d10t']) assert.ok(automod.checkName(name, always), name);
  for (const name of ['idiotic', 'other', 'Luke']) assert.equal(automod.checkName(name, always), null, name);
});

test('folding and fingerprints', () => {
  assert.equal(fold('ÀÉ  Ø\n\nß'), 'ae o ss');
  assert.equal(fold('ﷺ㌀a'), ' a');
  assert.equal(fingerprint('Buy  NOW!!'), fingerprint('buy now'));
  assert.notEqual(fingerprint('buy now'), fingerprint('buy then'));
  assert.notEqual(fingerprint('🎉'), fingerprint('👍'));
  assert.equal(fingerprint('  '), null);
});

test('links are found however they are written', () => {
  const hosts = (text: string) => findLinks(text).map(({ host }) => host);
  assert.deepEqual(hosts('see https://Example.com/a, <http://x.test> and [text](https://y.test/b)'), ['example.com', 'x.test', 'y.test']);
  assert.deepEqual(hosts('evil.test/path or www.evil.test or HTTPS://EVIL.test'), ['evil.test', 'evil.test', 'www.evil.test'].sort((a, b) => a.length - b.length));
  assert.deepEqual(hosts('https://good.test@evil.test/x'), ['evil.test']);
  assert.deepEqual(hosts('https://good.test\\@evil.test'), ['good.test']);
  assert.deepEqual(hosts('https://ev\u200bil.test'), ['evil.test']);
  assert.deepEqual(hosts('http://127.0.0.1:80/ http://[::1]/ localhost:3000/x'), ['127.0.0.1', '::1', 'localhost']);
  assert.deepEqual(hosts('and/or 1/2 file.txt e.g. node.js a.b ://  // 24/7'), []);
  assert.deepEqual(hosts('https://a.test/https://b.test'), ['a.test', 'b.test']);
});

test('allowed addresses and invites', () => {
  const check = (text: string, config: LinksConfig) => findForbiddenLink(findLinks(text), config);
  const all: LinksConfig = { only: 'all', allowed_hosts: ['example.com'] };
  assert.equal(check('https://example.com/a https://www.example.com', all), null);
  assert.equal(check('https://notexample.com', all), 'notexample.com');
  assert.equal(check('https://example.com.evil.test', all), 'example.com.evil.test');
  const invites: LinksConfig = { only: 'invites', allowed_hosts: ['mine.test'] };
  assert.equal(check('https://discord.gg/abc', invites), 'discord.gg');
  assert.equal(check('discord.com/invite/abc', invites), 'discord.com');
  assert.equal(check('https://other.test/invite/ABCD-1234', invites), 'other.test');
  assert.equal(check('https://mine.test/invite/ABCD-1234 https://youtube.com/watch https://discord.com/channels/1', invites), null);
});

test('what counts as spam', () => {
  assert.equal(countEmoji('👍🏽 👨‍👩‍👧 🇩🇪 <:cat:0a55a55a-1111-4111-8111-a55a55a55a55> 1️⃣ © 3 #'), 5);
  assert.equal(countMentions('@everyone <@abc> <@&abc> @here me@everyone.test @everyones'), 5);
  assert.equal(shareOfCapitals('HELLO EVERYBODY'), 100);
  assert.equal(shareOfCapitals('OK LOL'), 0);
  assert.equal(shareOfCapitals('please read https://EXAMPLE.COM/AAAAAAAAAAAAAAAAAAAAAA'), 0);
  assert.equal(spam({ capitals: 70 })('WHY IS NOBODY HERE'), true);
  assert.equal(spam({ capitals: 70 })('Why is NOBODY here'), false);
  assert.equal(spam({ lines: 3 })('a\nb\nc\n\n'), false);
  assert.equal(spam({ lines: 3 })('a\n\n\nb'), true);
  assert.equal(spam({ emoji: 0 })('hi 👍'), true);
  assert.equal(spam({ mentions: 1 })('<@a> hi'), false);
});

test('rates count every channel and forget quiet members', () => {
  const recent = new RecentPosts(3, 5);
  const post = (at: number, text = 'x') => ({ at, channelId: 'c', text });
  const rate = { count: 2, seconds: 10 };
  assert.equal(exceeds(recent.add('a', post(0), 10_000), rate), false);
  assert.equal(exceeds(recent.add('a', post(1), 10_000), rate), false);
  assert.equal(exceeds(recent.add('a', post(2), 10_000), rate), true);
  assert.equal(exceeds(recent.add('a', post(10_001), 10_000), rate), false);
  for (let i = 0; i < 20; i++) recent.add('a', post(10_002), 10_000);
  assert.equal(recent.add('a', post(10_003), 10_000).length, 5);
  for (const id of ['b', 'c', 'd', 'e']) recent.add(id, post(10_004), 10_000);
  assert.equal(recent.size, 3);
  recent.add('f', post(50_000), 10_000);
  assert.equal(recent.size, 1);

  const posts = [0, 1, 2].map((at) => ({ ...post(at), channelId: at ? 'c' : 'exempt' }));
  const config = { flood: rate, repeats: null, mentions: null, emoji: null, lines: null, capitals: null };
  assert.equal(compileAutomod([rule('spam', config)]).check({ content: 'x', posts }, always).length, 1);
  assert.equal(compileAutomod([rule('spam', config, { exempt_channel_ids: ['exempt'] })]).check({ content: 'x', posts }, always).length, 0);
});

test('nonsense is refused when a rule is saved', () => {
  assert.equal(typeof readConfig('words', null), 'string');
  assert.equal(typeof readConfig('words', { words: [] }), 'string');
  assert.equal(typeof readConfig('words', { words: [1] }), 'string');
  assert.equal(typeof readConfig('words', { words: ['x'.repeat(61)] }), 'string');
  assert.equal(typeof readConfig('words', { words: Array(5001).fill('abc') }), 'string');
  assert.deepEqual(readConfig('words', { words: [' a  b ', 'a b', ''], extra: 1 }), { words: ['a b'], allowed: [], check_names: false });
  assert.equal(typeof readConfig('spam', {}), 'string');
  assert.equal(typeof readConfig('spam', { flood: { count: 0, seconds: 1 } }), 'string');
  assert.equal(typeof readConfig('spam', { mentions: 1.5 }), 'string');
  assert.equal(typeof readConfig('links', { only: 'some' }), 'string');
  assert.equal(typeof readConfig('links', { only: 'all', allowed_hosts: ['not a host'] }), 'string');
  assert.deepEqual(readConfig('links', { only: 'all', allowed_hosts: ['https://Example.com/path', 'example.com'] }), { only: 'all', allowed_hosts: ['example.com'] });
});

// How much work a text makes may grow with its length, but not faster. Counting characters instead of time would need
// hooks in the code, so this only makes sure that nothing explodes: with quadratic steps these would take minutes.
test('hostile texts are checked in reasonable time', { timeout: 60_000 }, () => {
  const list = Array.from({ length: 5000 }, (_, i) => `*w${i.toString(36)}x${(i * 7919).toString(36)}*`);
  const automod = compileAutomod([
    rule('words', { words: [...list, 'a'.repeat(60)], allowed: ['*a*', '*b*'], check_names: false }),
    rule('links', { only: 'all', allowed_hosts: ['a.test'] }),
    rule('spam', { flood: null, repeats: null, mentions: 200, emoji: 200, lines: 200, capitals: 100 })
  ]);
  for (const part of ['a', 'a ', 'a.', '.', '/', '://', 'http://', 'a.a/', 'www.', '@', '1', '!', 'a\u0301', '\u0301', '\u200b', '🇦', 'ﷺ', '👨‍', '<@', '<a:', '`', 'a-', '[', ' \n', 'Ⱥ', 'x@']) {
    automod.check({ content: part.repeat(Math.ceil(4000 / part.length)).slice(0, 4000), fileNames: ['x'.repeat(5000)] }, always);
    automod.check({ content: part.repeat(100_000) }, always);
  }
});
