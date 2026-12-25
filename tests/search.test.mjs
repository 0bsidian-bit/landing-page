// What the search bar does with what is typed (src/site/search.ts)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/site/search.ts'], bundle: true, format: 'esm', write: false });
const { addressFrom, normalizeUrl, urlFor, webAddress } = await import(`data:text/javascript,${encodeURIComponent(outputFiles[0].text)}`);

const codes = [
  { code: 'bnf', url: 'https://bnf.nice.org.uk/search/?q=%s' },
  { code: 'nice', url: 'https://www.nice.org.uk/search?q=' },
];
const go = (query, engine = 'google') => urlFor(query, codes, engine);

test('words are searched with the chosen engine', () => {
  assert.equal(go('heart failure'), 'https://www.google.com/search?q=heart%20failure');
  assert.equal(go('a&b #1', 'duckduckgo'), 'https://duckduckgo.com/?q=a%26b%20%231');
});

test('addresses open the site', () => {
  assert.equal(go('github.com'), 'https://github.com/');
  assert.equal(go('www.example.museum/x?y=1'), 'https://www.example.museum/x?y=1');
  assert.equal(go('http://example.com'), 'http://example.com/');
  assert.equal(go('localhost:8787'), 'http://localhost:8787/');
  assert.equal(go('192.168.0.1/admin'), 'http://192.168.0.1/admin');
});

test('things that only look like addresses are searched', () => {
  for (const text of ['node.js', 'Dr.Smith', 'file.py', 'e.g', 'two words.com']) assert.equal(addressFrom(text), null, text);
});

test('bangs and your own shortcodes', () => {
  assert.equal(go('!yt lofi beats'), 'https://www.youtube.com/results?search_query=lofi%20beats');
  assert.equal(go('!PM sepsis'), 'https://pubmed.ncbi.nlm.nih.gov/?term=sepsis');
  assert.equal(go('!bnf amoxicillin'), 'https://bnf.nice.org.uk/search/?q=amoxicillin');
  assert.equal(go('!nice asthma'), 'https://www.nice.org.uk/search?q=asthma');
  assert.equal(go('!bnf'), 'https://bnf.nice.org.uk/');
  assert.equal(go('!w'), 'https://en.wikipedia.org/');
  assert.equal(go('!nope thing'), 'https://www.google.com/search?q=!nope%20thing');
});

test('only web addresses can be saved', () => {
  assert.equal(normalizeUrl('uworld.com'), 'https://uworld.com/');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl(`https://a.com/${'x'.repeat(300)}`), null);
  assert.equal(normalizeUrl(42), null);
});

test('addresses in other alphabets and newer endings open too', () => {
  assert.equal(go('münchen.de'), 'https://xn--mnchen-3ya.de/');
  assert.equal(go('example.photography'), 'https://example.photography/');
});

test('a stray word is not saved as an address', () => {
  for (const text of ['hello', 'a.b', 'https://x']) assert.equal(webAddress(text), null, text);
  for (const text of ['uworld.com', 'münchen.de', 'localhost:3000', '10.0.0.1']) assert.ok(webAddress(text), text);
});

test('names and file names are searched', () => {
  for (const text of ['Dr.Li', 'main.rs', 'file.rb', 'app.go']) assert.equal(addressFrom(text), null, text);
  for (const text of ['brew.sh', 'GITHUB.COM', 'example.museum/x']) assert.ok(addressFrom(text), text);
});
