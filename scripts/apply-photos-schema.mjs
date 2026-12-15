#!/usr/bin/env node
// Adds the photos/albums schema from seed/emdash-poc.json to an existing
// EmDash site. Seeds only apply to a new database, so a site set up before the
// photos section needs these collections, relations, fields and the photo_tag
// taxonomy created through the API. Only missing items are created; nothing
// existing is changed or deleted.
//
//   pnpm schema:photos                              # dry run against localhost
//   pnpm schema:photos --target=https://demaree.me  # dry run against a site
//   pnpm schema:photos --target=https://demaree.me --apply
//
// Remote targets need EMDASH_API_TOKEN: an API token created in the EmDash
// admin with schema write and taxonomy manage permissions.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COLLECTIONS = ['photos', 'albums'];
const RELATIONS = ['album_photos', 'album_cover'];
const TAXONOMIES = ['photo_tag'];

const { values } = parseArgs({ options: {
  target: { type: 'string' },
  apply: { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
} });
if (values.help) {
  console.log('Usage: pnpm schema:photos [--target=https://site] [--apply]');
  process.exit(0);
}

const target = new URL(values.target ?? 'http://localhost:4321').origin;
const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(target).hostname);
if (!local && !target.startsWith('https://')) throw new Error('Remote targets must use HTTPS.');

async function token() {
  const env = process.env.EMDASH_API_TOKEN ?? process.env.EMDASH_TOKEN;
  if (env) return env;
  if (!local) throw new Error('Set EMDASH_API_TOKEN to an admin API token for this site.');
  // Built into EmDash's development server; it rejects production requests.
  const response = await fetch(`${target}/_emdash/api/setup/dev-bypass?content=0&token=1`, { redirect: 'manual' });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.data?.token) throw new Error('Local sign-in failed. Is the development server running?');
  return payload.data.token;
}

const bearer = await token();
async function api(method, endpoint, body, optional = false) {
  const headers = { Authorization: `Bearer ${bearer}` };
  if (method !== 'GET') Object.assign(headers, { 'X-EmDash-Request': '1', Origin: target, 'Content-Type': 'application/json' });
  const response = await fetch(`${target}/_emdash/api${endpoint}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  });
  const payload = (response.headers.get('content-type') ?? '').includes('json') ? await response.json() : null;
  if (optional && response.status === 404) return null;
  if (!response.ok || !payload?.success) {
    const detail = payload?.error ? `${payload.error.code}: ${payload.error.message}` : 'non-JSON response';
    throw new Error(`${method} ${endpoint}: HTTP ${response.status}, ${detail}`);
  }
  return payload.data;
}

const seed = JSON.parse(await readFile(path.join(root, 'seed/emdash-poc.json'), 'utf8'));
const pick = (list, key, names) => names.map((name) => {
  const item = (list ?? []).find((entry) => entry[key] === name);
  if (!item) throw new Error(`seed/emdash-poc.json has no ${name}.`);
  return item;
});
const collections = pick(seed.collections, 'slug', COLLECTIONS);
const relations = pick(seed.relations, 'slug', RELATIONS);
const taxonomies = pick(seed.taxonomies, 'name', TAXONOMIES);

const plan = [];
const existingCollections = new Map();
for (const collection of collections) {
  const found = await api('GET', `/schema/collections/${collection.slug}?includeFields=true`, undefined, true);
  existingCollections.set(collection.slug, found?.item);
  if (!found) {
    const { fields: _fields, dateField: _dateField, ...body } = collection;
    plan.push({ label: `collection ${collection.slug}`, run: () => api('POST', '/schema/collections', body) });
  }
}
const relationList = await api('GET', '/relations');
const existingRelations = new Set((relationList.items ?? relationList.relations ?? relationList ?? []).map((relation) => relation.slug));
for (const relation of relations) {
  if (!existingRelations.has(relation.slug)) plan.push({ label: `relation ${relation.slug}`, run: () => api('POST', '/relations', relation) });
}
for (const collection of collections) {
  const existing = new Set((existingCollections.get(collection.slug)?.fields ?? []).map((field) => field.slug));
  collection.fields.forEach((field, sortOrder) => {
    if (existing.has(field.slug)) return;
    plan.push({ label: `field ${collection.slug}.${field.slug}`, run: () => api('POST', `/schema/collections/${collection.slug}/fields`, {
      validation: null, ...field, sortOrder,
    }) });
  });
}
const taxonomyList = await api('GET', '/taxonomies');
const existingTaxonomies = new Set((taxonomyList.taxonomies ?? taxonomyList.items ?? taxonomyList ?? []).map((taxonomy) => taxonomy.name));
for (const taxonomy of taxonomies) {
  if (!existingTaxonomies.has(taxonomy.name)) plan.push({ label: `taxonomy ${taxonomy.name}`, run: () => api('POST', '/taxonomies', taxonomy) });
}

if (!plan.length) {
  console.log(`${target} already has the photos schema.`);
  process.exit(0);
}
console.log(`${values.apply ? 'Creating' : 'Would create'} on ${target}:`);
for (const step of plan) {
  console.log(`  ${step.label}`);
  if (values.apply) await step.run();
}
if (!values.apply) console.log('Dry run only. Add --apply to create these.');
else console.log('Done. Existing items were left unchanged.');
