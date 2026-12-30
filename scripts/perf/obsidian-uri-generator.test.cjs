const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../js/obsidian-uri-generator.js'), 'utf8');
const fixture = require('../../assets/data/obsidian-uri-generator-fixed-results.json');

async function tool() {
  const data = structuredClone(fixture);
  const parsed = [];
  class CountingURL extends URL {
    constructor(uri) {
      parsed.push(uri);
      super(uri);
    }
  }
  const field = { value: '' };
  const form = {
    elements: { action: { value: 'new' }, vault: field, file: field, content: field, silent: {}, append: {} },
    dataset: {}, addEventListener() {}, dispatchEvent() {}, replaceChildren() {},
  };
  const window = { document: { getElementById: () => form } };
  const fetch = async () => ({ ok: true, json: async () => data });
  vm.runInNewContext(source, { window, fetch, URL: CountingURL, Event });
  const { matches } = window.ObsidianURIRefresh;
  assert.equal(matches(data.observations[0].uri).length, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(form.dataset.referenceReady, 'true');
  return { matches, observations: data.observations, parsed };
}

test('matching reuses the 58 fixed observations and still parses each form value', async () => {
  const { matches, observations, parsed } = await tool();
  const sample = 'obsidian://new?vault=fixture&content=sample';
  matches(sample);
  parsed.length = 0;
  matches(sample);
  assert.deepEqual(parsed, [sample]);

  for (const observation of observations) {
    // The original raw-hash example has a fragment, so it must stay unmatched.
    const rows = matches(observation.uri);
    assert.equal(rows.includes(observation), !new URL(observation.uri).hash, observation.ref);
    const ordered = Array.from(rows);
    rows.length = 0;
    assert.deepEqual(Array.from(matches(observation.uri)), ordered);
  }
});

test('changing a reference refreshes only its own key and preserves duplicate order', async () => {
  const { matches, observations, parsed } = await tool();
  const [a, b] = observations;
  const uri = 'obsidian://new?vault=fixture&content=one%20two';
  matches(uri);
  a.uri = uri;
  b.uri = 'obsidian://new?content=one+two&vault=fixture';
  assert.deepEqual(Array.from(matches(uri)), [a, b]);
  parsed.length = 0;
  a.uri = 'obsidian://new?vault=other';
  assert.deepEqual(Array.from(matches(uri)), [b]);
  assert.deepEqual(parsed, [uri, a.uri]);
  assert.equal(matches(uri + '&vault=fixture').length, 0);
  assert.equal(matches(uri + '#fragment').length, 0);
});
