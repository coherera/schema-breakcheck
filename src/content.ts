import { posix } from 'node:path';
import { change, type Change } from './types.js';
import { canon, clip, isObj, own, ptr, show, showList, type Obj } from './util.js';
import { parseSchemaYaml } from './yaml-schema.js';

/**
 * Content models: Strapi, WordPress Advanced Custom Fields (ACF) and Drupal configuration.
 *
 * Every type and field is read into two things. `raw` is everything the file says about it, and `facts` is what the rules
 * understand of that, each fact under the key it comes from. A rule that reports a difference claims its key. A key that
 * changed and that nobody claims is reported too, so no change of content goes by without an answer. So a value in a form
 * that the facts do not understand is never read as "no change".
 */
export type System = 'strapi' | 'acf' | 'drupal';

// ---- Which files, by their place and then by their content

const STRAPI_TYPE = /^(.*?)(?:^|\/)src\/(api|extensions)\/([^/]+)\/content-types\/([^/]+)\/schema\.json$/;
const STRAPI_PART = /^(.*?)(?:^|\/)src\/components\/([^/]+)\/([^/]+)\.json$/;
const ACF_FILE = /(?:^|\/)acf-json\/[^/]+\.json$/;
const DRUPAL_FILE = /(?:^|\/)(?:field\.storage\.[^./]+\.[^./]+|field\.field\.[^./]+\.[^./]+\.[^./]+|(?:node|media|block_content)\.type\.[^./]+|paragraphs\.paragraphs_type\.[^./]+|taxonomy\.vocabulary\.[^./]+)\.ya?ml$/;
/** Code of others that is committed along, and the translations of Drupal, which hold only the translated texts. */
const NOT_OURS = /(?:^|\/)(?:vendor|contrib|core\/(?:modules|profiles|themes|recipes))\//;
const TRANSLATION = /(?:^|\/)language\/[^/]+\/[^/]+$/;

/** The system whose files are kept in such a place. */
export function contentPlace(path: string): System | undefined {
  if (STRAPI_TYPE.test(path) || STRAPI_PART.test(path)) return 'strapi';
  if (NOT_OURS.test(path)) return undefined;
  if (ACF_FILE.test(path)) return 'acf';
  return DRUPAL_FILE.test(path) && !TRANSLATION.test(path) ? 'drupal' : undefined;
}

/** `broken` is `sure` when the place alone says that the file should have been read. */
type Read = { items: Item[]; odd?: string[] } | { broken: string; sure: boolean };

const isGroup = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 && v.every(isGroup) : isObj(v) && typeof v.key === 'string' && v.key.startsWith('group_') && Array.isArray(v.fields));
/** ACF keeps post types, taxonomies and options pages in the same folder. */
const ACF_OTHER = /^(?:post_type|taxonomy|ui_options_page)_/;

function looksLikeDrupal(id: string, v: Obj): boolean {
  if (id.startsWith('field.storage.')) return typeof v.type === 'string' && (v.field_name !== undefined || v.entity_type !== undefined);
  if (id.startsWith('field.field.')) return v.field_name !== undefined && v.bundle !== undefined;
  if (id.startsWith('taxonomy.')) return typeof v.vid === 'string';
  // A node type names itself in `type`, and the other types in `id`.
  return typeof (id.startsWith('node.') ? v.type : v.id) === 'string';
}

/** One run asks about the same text several times, and parsing YAML is what takes long. diffContent empties it. */
const parsed = new Map<string, Read | undefined>();

/** One revision of one file. `undefined` when it is not a content model. */
function readFile(path: string, text: string): Read | undefined {
  const key = `${path}\0${text}`;
  if (!parsed.has(key)) parsed.set(key, parseFile(path, text));
  return parsed.get(key);
}

/** Real models stay below 30. Everything here walks down step by step, and has to come back. */
const MAX_DEPTH = 200;
const deeper = (v: unknown, than: number): boolean => typeof v === 'object' && v !== null && (than === 0 || Object.values(v).some((x) => deeper(x, than - 1)));

function parseFile(path: string, text: string): Read | undefined {
  const system = contentPlace(path);
  if (!system) return undefined;
  const sure = !STRAPI_PART.test(path);
  let v: unknown;
  /** What other YAML readers than ours may take in another way. */
  let odd: string[] = [];
  if (system === 'drupal') {
    const y = parseSchemaYaml(text);
    if (!y.ok) return { broken: y.reason, sure };
    v = y.value;
    odd = [...y.odd, ...[...y.short].filter(([, plain]) => !plain).map(([key]) => `quoted ${key}`)];
  } else {
    try {
      v = JSON.parse(text.replace(/^\ufeff/, ''));
    } catch {
      return { broken: text.trim() === '' ? 'the file is empty' : 'it is not valid JSON', sure };
    }
  }
  // A JSON Schema is never a content model. Another `$schema` only helps an editor.
  if (isObj(v) && /json-schema\.org/i.test(String(own(v, '$schema') ?? ''))) return undefined;
  if (deeper(v, MAX_DEPTH)) return { broken: 'it is nested too deeply', sure };
  try {
    if (system === 'strapi') {
      if (isObj(v) && isObj(v.attributes) && (sure || isObj(v.info) || v.collectionName !== undefined)) return { items: [readStrapi(path, v)] };
      return STRAPI_TYPE.test(path) ? { broken: 'it has no attributes', sure } : undefined;
    }
    if (system === 'acf') {
      if (isObj(v) && ACF_OTHER.test(String(v.key))) return undefined;
      return isGroup(v) ? { items: (Array.isArray(v) ? (v as Obj[]) : [v as Obj]).map((g) => readAcf(path, g)) } : undefined;
    }
    const id = posix.basename(path).replace(/\.ya?ml$/i, '');
    return isObj(v) && looksLikeDrupal(id, v) ? { items: [readDrupal(path, id, v)], odd } : undefined;
  } catch (e) {
    if (e instanceof Unreadable) return { broken: e.message, sure };
    throw e;
  }
}

/** Is this revision of a file a content model, or a file in the place of one that cannot be read? */
export function isContent(path: string, text: string): boolean {
  const r = readFile(path, text);
  return r !== undefined && ('items' in r || r.sure);
}

/** Is this a file in the place of a content model that cannot be read? */
export function unreadable(path: string, text: string): boolean {
  const r = readFile(path, text);
  return r !== undefined && 'broken' in r;
}

// ---- The shape every file is read into

interface Limit {
  dir: 'min' | 'max' | 'pattern';
  value: number | string | undefined;
}

/** What the rules understand. Every part is under the key of `raw` that it comes from. */
interface Facts {
  type?: [string, string];
  required?: [string, boolean];
  nullable?: [string, boolean];
  many?: [string, boolean];
  exposed?: [string, boolean];
  target?: [string, string | undefined];
  /** Allowed values. `undefined` means that any value is allowed. */
  lists: Record<string, string[] | undefined>;
  limits: Record<string, Limit>;
  /** Names that readers use in the address of the API. */
  names: Record<string, string | undefined>;
  /** The form in which a reader gets the value. */
  shape: Record<string, string | undefined>;
}

interface Thing {
  facts: Facts;
  raw: Obj;
}

interface Field extends Thing {
  name: string;
  /** ACF's own id. The same key under another name is a rename. */
  key?: string | undefined;
  /** Dotted names from the top, for messages. */
  path: string;
  at: string;
  noun: 'field' | 'layout';
  kids?: Field[];
}

interface Item extends Thing {
  system: System;
  id: string;
  /** The folder or app that the id is in. The same id in two folders is two items. */
  scope: string;
  file: string;
  label: string;
  noun: string;
  rank: 'type' | 'field';
  fields: Field[];
  /** Items that say enough when they are removed or added too. */
  under: string[];
}

const blank = (): Facts => ({ lists: {}, limits: {}, names: {}, shape: {} });

class Unreadable extends Error {}
const bad = (why: string): never => {
  throw new Unreadable(why);
};

/** A number, or `undefined` for nothing and for what is not a number. The second shows as a key that changed. */
function num(v: unknown): number | undefined {
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number') return v;
  return typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
}

const values = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : canon(x))) : undefined);

function limit(f: Facts, key: string, dir: Limit['dir'], raw: unknown, none: number[] = []): void {
  const n = dir === 'pattern' ? (typeof raw === 'string' && raw !== '' ? raw : num(raw)) : num(raw);
  f.limits[key] = { dir, value: typeof n === 'number' && none.includes(n) ? undefined : n };
}

/** Without a prototype, so that a key `__proto__` is a key like any other. */
const bare = (): Obj => Object.create(null) as Obj;

/** The keys of `v` but for some, and those of some objects inside it as `outer.inner`. */
function flat(v: Obj, drop: string[], open: string[], at = ''): Obj {
  const out = bare();
  for (const [k, x] of Object.entries(v)) {
    if (drop.includes(at + k)) continue;
    if (open.includes(at + k) && isObj(x)) Object.assign(out, flat(x, drop, open, `${at}${k}.`));
    else out[at + k] = x;
  }
  return out;
}

const pointer = (key: string): string => ptr(...key.split('.'));

// ---- Strapi

function strapiField(name: string, def: unknown): Field {
  if (!isObj(def)) return bad(`attribute ${show(name)} is not an object`);
  const t = typeof def.type === 'string' ? def.type : bad(`attribute ${show(name)} has no type`);
  const f = blank();
  f.type = ['type', t];
  f.required = ['required', def.required === true];
  f.exposed = ['private', def.private !== true];
  if (t === 'component') f.many = ['repeatable', def.repeatable === true];
  else if (t === 'media') f.many = ['multiple', def.multiple === true];
  else if (t === 'relation') f.many = ['relation', /Many$|^manyWay$/.test(String(def.relation ?? ''))];
  if (t === 'enumeration') f.lists.enum = values(def.enum) ?? bad(`attribute ${show(name)} has no list of values`);
  if (t === 'dynamiczone') f.lists.components = values(def.components) ?? bad(`attribute ${show(name)} has no list of components`);
  if (t === 'media') f.lists.allowedTypes = values(def.allowedTypes);
  for (const [key, dir] of [['min', 'min'], ['max', 'max'], ['minLength', 'min'], ['maxLength', 'max'], ['regex', 'pattern']] as const) limit(f, key, dir, def[key]);
  f.limits.unique = { dir: 'pattern', value: def.unique === true ? 'on' : undefined };
  if (t === 'relation') f.target = ['target', typeof def.target === 'string' ? def.target : undefined];
  if (t === 'component') f.target = ['component', typeof def.component === 'string' ? def.component : undefined];
  return { name, path: name, at: ptr('attributes', name), noun: 'field', facts: f, raw: def };
}

function readStrapi(path: string, v: Obj): Item {
  const type = STRAPI_TYPE.exec(path);
  const part = STRAPI_PART.exec(path);
  const id = type ? `${type[2] === 'api' ? 'api' : 'plugin'}::${type[3]}.${type[4]}` : `${part?.[2]}.${part?.[3]}`;
  const f = blank();
  if (type) f.many = ['kind', v.kind === 'collectionType'];
  const raw = flat(v, ['attributes'], ['info', 'options']);
  if (type) for (const k of ['info.singularName', 'info.pluralName']) f.names[k] = typeof raw[k] === 'string' ? (raw[k] as string) : undefined;
  const fields = Object.entries(v.attributes as Obj).map(([n, a]) => strapiField(n, a));
  return { system: 'strapi', id, scope: (type ?? part)?.[1] ?? '', file: path, label: id, noun: type ? 'content type' : 'component', rank: 'type', facts: f, raw, fields, under: [] };
}

// ---- Advanced Custom Fields

/** Fields that hold no value. */
const ACF_EMPTY = new Set(['tab', 'accordion', 'message']);
const ACF_LISTS_OF = new Set(['repeater', 'gallery', 'relationship', 'checkbox', 'flexible_content']);
const ACF_CHOICE = new Set(['select', 'radio', 'checkbox', 'button_group']);
const ACF_BOOL = new Set(['required', 'allow_null', 'multiple', 'show_in_rest', 'pagination']);
const ACF_LIMITS = [['min', 'min'], ['max', 'max'], ['maxlength', 'max'], ['min_width', 'min'], ['min_height', 'min'], ['min_size', 'min'], ['max_width', 'max'], ['max_height', 'max'], ['max_size', 'max']] as const;

/** ACF writes these about the file itself or about the place of a field in it. */
const ACF_DERIVED = new Set(['local', 'local_file', 'parent_repeater']);

const nothing = (v: unknown): boolean => v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0);

/**
 * ACF writes the same thing in several ways: a key that is empty or not there, 0 or false, "5" or 5, and 0 for "no
 * limit" except on numbers. Only these are made one. `false` counts as empty only for the switches in ACF_BOOL.
 */
function acfRaw(def: Obj, drop: string[], type: string): Obj {
  const out = bare();
  const zeroIsNone = type !== 'number' && type !== 'range';
  for (const [k, v] of Object.entries(def)) {
    if (drop.includes(k) || ACF_DERIVED.has(k)) continue;
    let x = v;
    if (ACF_BOOL.has(k) && (v === 0 || v === '0')) x = false;
    else if (ACF_BOOL.has(k) && (v === 1 || v === '1')) x = true;
    else if (ACF_LIMITS.some(([l]) => l === k) && num(v) !== undefined) x = zeroIsNone && num(v) === 0 ? '' : num(v);
    if (x === false && !ACF_BOOL.has(k)) out[k] = x;
    else if (!nothing(x)) out[k] = x;
  }
  return out;
}

function acfFacts(f: Obj, type: string): Facts {
  const out = blank();
  out.type = ['type', type];
  out.required = ['required', f.required === true];
  out.nullable = ['allow_null', f.allow_null === true];
  if (ACF_LISTS_OF.has(type)) out.many = ['type', true];
  else if (['select', 'post_object', 'page_link', 'user'].includes(type)) out.many = ['multiple', f.multiple === true];
  else if (type === 'taxonomy') out.many = ['field_type', ['checkbox', 'multi_select'].includes(String(f.field_type))];
  else out.many = ['type', false];
  if (ACF_CHOICE.has(type)) {
    const c = f.choices ?? [];
    const l = isObj(c) ? Object.keys(c) : values(c);
    if (l) out.lists.choices = l;
  }
  for (const k of ['post_type', 'taxonomy', 'role', 'post_status', 'mime_types']) {
    const v = f[k];
    if (type === 'taxonomy' && k === 'taxonomy') continue;
    const l = typeof v === 'string' ? v.split(/[\s,]+/).filter(Boolean) : values(v);
    if (v === undefined || l) out.lists[k] = k === 'mime_types' ? l?.map((x) => x.replace(/^\./, '').toLowerCase()) : l;
  }
  if (type === 'taxonomy') out.target = ['taxonomy', typeof f.taxonomy === 'string' ? f.taxonomy : undefined];
  for (const [k, dir] of ACF_LIMITS) limit(out, k, dir, f[k]);
  limit(out, 'step', 'pattern', f.step);
  for (const k of ['return_format', 'new_lines']) out.shape[k] = typeof f[k] === 'string' ? (f[k] as string) : undefined;
  return out;
}

function acfFields(fields: unknown, parent: string, at: string): Field[] {
  if (!Array.isArray(fields)) return bad('a list of fields is not a list');
  const out: Field[] = [];
  for (const def of fields) {
    if (!isObj(def)) return bad('a field is not an object');
    const type = typeof def.type === 'string' ? def.type : bad('a field has no type');
    if (ACF_EMPTY.has(type)) continue;
    const key = typeof def.key === 'string' ? def.key : undefined;
    const name = typeof def.name === 'string' && def.name !== '' ? def.name : (key ?? bad('a field has no name and no key'));
    const path = parent === '' ? name : `${parent}.${name}`;
    const here = `${at}${ptr(name)}`;
    const raw = acfRaw(def, ['name', 'sub_fields', 'layouts'], type);
    const field: Field = { name, key, path, at: here, noun: 'field', facts: acfFacts(raw, type), raw };
    if (type === 'flexible_content') {
      const layouts: unknown[] = Array.isArray(def.layouts) ? def.layouts : isObj(def.layouts) ? Object.values(def.layouts) : [];
      field.kids = layouts.map((l): Field => {
        if (!isObj(l) || typeof l.name !== 'string') return bad('a layout has no name');
        const lr = acfRaw(l, ['name', 'sub_fields'], 'layout');
        const f = blank();
        for (const k of ['min', 'max'] as const) limit(f, k, k, lr[k]);
        const there = `${here}${ptr('layouts', l.name)}`;
        return { name: l.name, key: typeof l.key === 'string' ? l.key : undefined, path: `${path}.${l.name}`, at: there, noun: 'layout', facts: f, raw: lr, kids: acfFields(l.sub_fields ?? [], `${path}.${l.name}`, `${there}${ptr('sub_fields')}`) };
      });
    } else if (def.sub_fields !== undefined) field.kids = acfFields(def.sub_fields, path, `${here}${ptr('sub_fields')}`);
    out.push(field);
  }
  return out;
}

function readAcf(path: string, g: Obj): Item {
  const raw = acfRaw(g, ['key', 'fields', 'modified'], 'group');
  const f = blank();
  f.exposed = ['show_in_rest', raw.show_in_rest === true];
  const title = typeof g.title === 'string' ? g.title : (g.key as string);
  return { system: 'acf', id: g.key as string, scope: posix.dirname(path), file: path, label: title, noun: 'field group', rank: 'type', facts: f, raw, fields: acfFields(g.fields, '', ptr('fields')), under: [] };
}

// ---- Drupal

/** Drupal keeps a checksum of the file that it was installed from there. */
const DRUPAL_DERIVED = ['_core'];
const BUNDLE_CONFIG: Record<string, string> = { node: 'node.type.', taxonomy_term: 'taxonomy.vocabulary.', media: 'media.type.', paragraph: 'paragraphs.paragraphs_type.', block_content: 'block_content.type.' };
const BUNDLE_ID = /^(?:(?:node|media|block_content)\.type|paragraphs\.paragraphs_type|taxonomy\.vocabulary)\./;

function drupalAllowed(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.map((x) => String(isObj(x) ? (x.value ?? canon(x)) : x));
  return isObj(v) ? Object.keys(v) : undefined;
}

function readDrupal(path: string, id: string, v: Obj): Item {
  const parts = id.split('.');
  const raw = flat(v, DRUPAL_DERIVED, ['dependencies', 'settings', 'settings.handler_settings']);
  // The order in these lists means nothing.
  for (const k of ['dependencies.module', 'dependencies.theme', 'dependencies.config', 'dependencies.content']) if (Array.isArray(raw[k])) raw[k] = (raw[k] as unknown[]).map(String).sort();
  const f = blank();
  const base = { system: 'drupal' as const, id, scope: posix.dirname(path), file: path, label: id, fields: [], facts: f, raw };
  if (id.startsWith('field.storage.')) {
    const type = String(v.type);
    f.type = ['type', type];
    const card = num(v.cardinality);
    if (card !== undefined) {
      f.many = ['cardinality', card !== 1];
      f.limits.cardinality = { dir: 'max', value: card === 1 ? undefined : card < 0 ? Infinity : card };
    }
    // Values that code provides cannot be read.
    if (type.startsWith('list_') && !raw['settings.allowed_values_function']) {
      const l = drupalAllowed(raw['settings.allowed_values']);
      if (l) f.lists['settings.allowed_values'] = l;
    }
    limit(f, 'settings.max_length', 'max', raw['settings.max_length']);
    f.target = ['settings.target_type', typeof raw['settings.target_type'] === 'string' ? raw['settings.target_type'] : undefined];
    return { ...base, noun: 'field storage', rank: 'field', under: [] };
  }
  if (id.startsWith('field.field.')) {
    if (typeof v.field_type === 'string') f.type = ['field_type', v.field_type];
    f.required = ['required', v.required === true];
    // `negate` turns the list around.
    const bundles = raw['settings.handler_settings.target_bundles'];
    if (!raw['settings.handler_settings.negate'] && (bundles === undefined || bundles === null || isObj(bundles))) f.lists['settings.handler_settings.target_bundles'] = isObj(bundles) ? Object.keys(bundles) : undefined;
    const ext = raw['settings.file_extensions'];
    if (typeof ext === 'string') f.lists['settings.file_extensions'] = ext.split(/[\s,]+/).filter(Boolean);
    for (const k of ['min', 'max'] as const) limit(f, `settings.${k}`, k, raw[`settings.${k}`]);
    const entity = String(v.entity_type ?? parts[2]);
    const under = [`field.storage.${entity}.${String(v.field_name)}`, `${String(own(BUNDLE_CONFIG, entity) ?? '')}${String(v.bundle)}`];
    return { ...base, noun: 'field', rank: 'field', under };
  }
  return { ...base, noun: id.startsWith('taxonomy.') ? 'vocabulary' : id.startsWith('node.') ? 'content type' : `${(parts[0] as string).replace('_content', '')} type`, rank: 'type', under: [] };
}

// ---- Comparing one type or field

type Add = (rule: string, pointer: string, message: string, proof?: string) => void;

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const fmt = (v: number | string | undefined): string => (v === undefined ? 'not set' : v === Infinity ? 'unlimited' : String(v));

/** The types that each system has in its core. Drupal cannot change the type of a storage at all, so any type is known there. */
const KNOWN: Record<System, Set<string> | undefined> = {
  strapi: new Set(['string', 'text', 'richtext', 'blocks', 'email', 'password', 'date', 'time', 'datetime', 'timestamp', 'integer', 'biginteger', 'float', 'decimal', 'json', 'boolean', 'enumeration', 'media', 'relation', 'component', 'dynamiczone', 'uid']),
  acf: new Set([
    'text', 'textarea', 'number', 'range', 'email', 'url', 'password', 'image', 'file', 'wysiwyg', 'oembed', 'gallery', 'select', 'checkbox', 'radio', 'button_group', 'true_false', 'link', 'post_object',
    'page_link', 'relationship', 'taxonomy', 'user', 'google_map', 'date_picker', 'date_time_picker', 'time_picker', 'color_picker', 'group', 'repeater', 'flexible_content', 'clone',
  ]),
  drupal: undefined,
};
/** A change to a type that takes everything the old one took and gives readers the same kind of value. */
const WIDER: Record<System, Map<string, string[]>> = {
  strapi: new Map([['email', ['string', 'text']], ['uid', ['string', 'text']], ['enumeration', ['string', 'text']], ['string', ['text']], ['integer', ['float']]]),
  acf: new Map([['email', ['text', 'textarea']], ['url', ['text', 'textarea']], ['text', ['textarea']]]),
  drupal: new Map(),
};
/** Types that store the same value. Not safe: some APIs give them out as another type. */
const SAME = ['select', 'radio', 'button_group'];

function typeChange(sys: System, w: Facts, n: Facts): [string, string] {
  const [a, b] = [(w.type as [string, string])[1], (n.type as [string, string])[1]];
  const known = KNOWN[sys];
  if (known && !(known.has(a) && known.has(b))) return ['CM901', 'The tool does not know one of these types, so it cannot judge the change.'];
  if (WIDER[sys].get(a)?.includes(b)) return ['CM007', 'The new type takes everything the old one took, so readers may meet more.'];
  if (sys === 'acf' && SAME.includes(a) && SAME.includes(b) && w.many?.[1] === false && n.many?.[1] === false) return ['CM008', 'Both store the same value, but an editor behaves differently and some APIs give it out as another type.'];
  return ['CM006', 'Content saved with the old type does not fit the new one, and readers get another kind of value.'];
}

/**
 * Settings that the system shows to editors and does not use to store, check or give out content. A change of one is safe,
 * with the proof `documentation`. docs/RULES.md has the same lists.
 */
const COSMETIC: Record<System, string[]> = {
  strapi: ['description', 'configurable', 'info.displayName', 'info.description', 'info.icon'],
  acf: [
    'label', 'title', 'instructions', 'description', 'placeholder', 'prepend', 'append', 'wrapper', 'aria-label', 'collapsed', 'ui', 'ui_on_text', 'ui_off_text', 'layout', 'button_label', 'display_format',
    'first_day', 'toolbar', 'media_upload', 'tabs', 'delay', 'rows', 'preview_size', 'message', 'rows_per_page', 'ajax', 'elements', 'multi_expand', 'open', 'placement', 'toggle',
    'custom_choice_button_text', 'menu_order', 'position', 'style', 'label_placement', 'instruction_placement', 'hide_on_screen', 'display_title',
  ],
  drupal: ['description', 'help', 'weight'],
};
/** What the system fills in when an editor or a client gives no value. */
const DEFAULTS: Record<System, string[]> = { strapi: ['default'], acf: ['default_value'], drupal: ['default_value'] };

const HINTS: Record<string, string> = {
  'options.draftAndPublish': 'it decides which entries readers can see',
  'pluginOptions': 'it can decide whether each language has its own value',
  collectionName: 'it names the database table',
  key: 'code and saved content find the field by it',
  uuid: 'Drupal takes another uuid for another thing',
  conditional_logic: 'it decides when the field is shown and checked',
  'settings.allowed_values_function': 'the values come from code',
  translatable: 'it decides whether each language has its own value',
  location: 'it decides where the field group is used',
  active: 'a group that is not active is not loaded',
  clone: 'it decides which fields are copied in',
  writable: 'it decides whether the API accepts a value',
  status: 'it can turn the configuration off',
  pagination: 'it changes how rows are saved',
  'dependencies.module': 'without these modules the configuration cannot be imported',
  'dependencies.config': 'without these the configuration cannot be imported',
  'dependencies.enforced': 'removing what it names removes this too',
};

const changedKeys = (a: Obj, b: Obj): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => canon(own(a, k)) !== canon(own(b, k))).sort();

const named = (keys: string[]): string => {
  const shown = keys.slice(0, 8).map((k) => {
    const hint = own(HINTS, k);
    return `${clip(k, 80)}${typeof hint === 'string' ? ` (${hint})` : ''}`;
  });
  return `${shown.join(', ')}${keys.length > 8 ? ` and ${keys.length - 8} more` : ''}`;
};

const both = <T>(a: Record<string, T>, b: Record<string, T>): string[] => Object.keys(a).filter((k) => Object.hasOwn(b, k)).sort();

/** The labels of the choices that stay and are called otherwise. */
const relabeled = (a: unknown, b: unknown): string[] => (isObj(a) && isObj(b) ? Object.keys(a).filter((k) => Object.hasOwn(b, k) && canon(a[k]) !== canon(b[k])) : []);

/** Returns false when what is inside, such as the fields of a group, cannot be compared. */
function diffThing(sys: System, w: Thing, n: Thing, what: string, base: string, add: Add): boolean {
  const [a, b] = [w.facts, n.facts];
  const Is = cap(what);
  const claimed = new Set<string>();
  const say = (rule: string, key: string, message: string): void => {
    claimed.add(key);
    add(rule, base + pointer(key), message);
  };
  let lists = true;
  if (a.type && b.type && a.type[1] !== b.type[1]) {
    const [rule, why] = typeChange(sys, a, b);
    say(rule, b.type[0], `${Is} changed type from ${show(a.type[1])} to ${show(b.type[1])}. ${why}`);
    if (rule === 'CM006' || rule === 'CM901') return false;
    // The list of an enumeration that became a text goes with the type.
    lists = rule !== 'CM007';
    if (!lists) for (const k of Object.keys(a.lists)) claimed.add(k);
  }
  if (a.exposed && b.exposed && a.exposed[1] !== b.exposed[1]) {
    if (!b.exposed[1]) say('CM003', b.exposed[0], `${Is} is no longer given out by the API.`);
    else say('CM022', b.exposed[0], `${Is} is now given out by the API. Check that this is meant to be read.`);
  }
  if (a.many && b.many && a.many[1] !== b.many[1]) say('CM013', b.many[0], `${Is} went from ${a.many[1] ? 'many values to one' : 'one value to many'}. Readers and editors use the old shape.`);
  if (a.required && b.required && a.required[1] !== b.required[1]) {
    if (b.required[1]) say('CM011', b.required[0], `${Is} is now required, so content saved before without a value fails on the next save.`);
    else say('CM012', b.required[0], `${Is} is no longer required, so readers may meet a missing value.`);
  }
  if (a.nullable && b.nullable && a.nullable[1] !== b.nullable[1]) {
    if (!b.nullable[1]) say('CM011', b.nullable[0], `${Is} no longer accepts an empty value, so content saved with one fails on the next save.`);
    else say('CM012', b.nullable[0], `${Is} now accepts an empty value, so readers may meet a missing value.`);
  }
  for (const key of lists ? both(a.lists, b.lists) : []) {
    const [x, y] = [a.lists[key], b.lists[key]];
    const list = `${key.split('.').at(-1) as string} of ${what}`;
    if (x === undefined && y !== undefined) say('CM009', key, `${list} now allows only ${showList(y)}. It allowed any value before.`);
    else if (x !== undefined && y === undefined) say('CM010', key, `${list} was taken away, so any value is allowed now.`);
    else if (x !== undefined && y !== undefined) {
      const [gone, fresh] = [x.filter((v) => !y.includes(v)), y.filter((v) => !x.includes(v))];
      if (gone.length > 0) say('CM009', key, `${list} no longer allows ${showList(gone)}.`);
      if (fresh.length > 0) say('CM010', key, `${list} now also allows ${showList(fresh)}. A reader with a fixed list may not handle it.`);
    }
  }
  const labels = sys === 'acf' ? relabeled(own(w.raw, 'choices'), own(n.raw, 'choices')) : [];
  const allowed = 'settings.allowed_values';
  if (sys === 'drupal' && a.lists[allowed] && canon(a.lists[allowed]) === canon(b.lists[allowed]) && canon(own(w.raw, allowed)) !== canon(own(n.raw, allowed))) {
    say('CM021', allowed, `The label of an allowed value of ${what} changed. Drupal shows the label to readers.`);
  }
  // `label` of a field or type, `name` of a content type or vocabulary.
  for (const key of sys === 'drupal' ? ['label', 'name'] : []) {
    if (canon(own(w.raw, key)) !== canon(own(n.raw, key))) say('CM021', key, `The ${key} of ${what} changed. Drupal can show it to readers.`);
  }
  // Without a default, an editor starts from the first choice.
  const [start, now] = [w, n].map((t) => (t.facts.type && SAME.includes(t.facts.type[1]) && !t.facts.many?.[1] && !t.facts.nullable?.[1] && own(t.raw, 'default_value') === undefined ? t.facts.lists.choices?.[0] : undefined));
  if (start !== undefined && now !== undefined && start !== now) add('CM020', base + pointer('choices'), `The first choice of ${what} went from ${show(start)} to ${show(now)}. There is no default, so an editor starts from the first.`);
  if (labels.length > 0 && [w, n].some((t) => ['label', 'array'].includes(String(own(t.raw, 'return_format'))))) {
    say('CM021', 'choices', `${Is} gives readers the label of a choice, and the label changed for ${showList(labels)}.`);
  }
  if (a.target && b.target && a.target[1] !== b.target[1]) {
    say('CM014', b.target[0], `The target of ${what} went from ${a.target[1] === undefined ? 'none' : show(a.target[1])} to ${b.target[1] === undefined ? 'none' : show(b.target[1])}.`);
  }
  for (const key of both(a.limits, b.limits)) {
    const [l, r] = [a.limits[key] as Limit, b.limits[key] as Limit];
    const [x, y] = [l.value, r.value];
    if (x === y) continue;
    if (key === 'cardinality' && a.many?.[1] !== b.many?.[1]) continue;
    const tighter = y !== undefined && (x === undefined || r.dir === 'pattern' || (r.dir === 'min' ? (y as number) > (x as number) : (y as number) < (x as number)));
    const text = `${key.split('.').at(-1) as string} of ${what} went from ${fmt(x)} to ${fmt(y)}`;
    say(tighter ? 'CM015' : 'CM016', key, `${text}. ${tighter ? 'Content that was valid may now be rejected.' : 'Readers may meet values they did not meet before.'}`);
  }
  for (const key of both(a.names, b.names)) {
    if (a.names[key] !== b.names[key]) say('CM017', key, `${key.split('.').at(-1) as string} of ${what} went from ${show(a.names[key] ?? 'not set')} to ${show(b.names[key] ?? 'not set')}. Readers use this name in the address of the API.`);
  }
  for (const key of both(a.shape, b.shape)) {
    const [x, y] = [a.shape[key], b.shape[key]];
    // With the key on one side only, what the system does without it is not known.
    if (x !== y && x !== undefined && y !== undefined) say('CM018', key, `${key} of ${what} went from ${show(x)} to ${show(y)}. Readers get the value in another form.`);
  }

  const left = changedKeys(w.raw, n.raw).filter((k) => !claimed.has(k));
  const take = (rule: string, keys: string[], message: string, proof?: string): void => {
    if (keys.length > 0) add(rule, base + pointer(keys[0] as string), message, proof);
  };
  // Choices that differ only in their labels, where readers get the stored value.
  const isLabels = (k: string): boolean => sys === 'acf' && k === 'choices' && labels.length > 0 && canon(Object.keys(own(w.raw, k) as Obj).sort()) === canon(Object.keys(own(n.raw, k) as Obj).sort());
  // WPGraphQL makes the name of a type from the title when it is given no other.
  const isName = (k: string): boolean => sys === 'acf' && k === 'title' && [w, n].some((t) => own(t.raw, 'show_in_graphql') && !own(t.raw, 'graphql_field_name'));
  const defaults = left.filter((k) => DEFAULTS[sys].includes(k));
  // A layout has no type. Its `display` is how the editor shows it, and that of a clone field is how values are saved.
  const cosmetic = left.filter((k) => (COSMETIC[sys].includes(k) && !isName(k) && !(k === 'layout' && b.type?.[1] === 'clone')) || isLabels(k) || (sys === 'acf' && k === 'display' && b.type === undefined && a.type === undefined));
  const unjudged = left.filter((k) => !defaults.includes(k) && !cosmetic.includes(k));
  take('CM020', defaults, `The default of ${what} changed, so content saved without a value gets another one.`);
  take('CM900', unjudged, `${Is} has settings that changed and that the tool cannot judge: ${named(unjudged)}.`);
  take('CM019', cosmetic, `${Is}: ${named(cosmetic)} changed. These only describe or lay out.`, 'documentation');
  return true;
}

// ---- Whether something that was added is new

/** The name under which ACF saves the value: the names on the way, joined. Layout names are not part of it. */
function metaNames(fields: Field[], before = ''): [string, Field][] {
  return fields.flatMap((f): [string, Field][] => {
    const name = `${before}${f.name}`;
    return [[name, f], ...(f.kids ?? []).flatMap((k) => (k.noun === 'layout' ? metaNames(k.kids ?? [], `${name}_`) : metaNames([k], `${name}_`)))];
  });
}

const allFields = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...allFields(f.kids ?? [])]);

/** What a clone field copies: keys of fields and of field groups. */
const targetsOf = (f: Field): string[] => (f.facts.type?.[1] === 'clone' ? (Array.isArray(f.raw.clone) ? (f.raw.clone as unknown[]).map(String) : ['?']) : []);

/** Strapi turns both `myName` and `my_name` into the same column. */
const column = (name: string): string => name.toLowerCase().replace(/[_-]/g, '');

/**
 * Names that Strapi keeps for itself, from RESERVED_ATTRIBUTE_NAMES and RESERVED_MODEL_NAMES in its @strapi/utils. Strapi
 * compares them in snake case, and this is a little stricter.
 */
const STRAPI_OWN = new Set(['id', 'documentid', 'createdat', 'updatedat', 'publishedat', 'createdby', 'updatedby', 'createdbyid', 'updatedbyid', 'entryid', 'localizations', 'meta', 'locale']);
const STRAPI_MODELS = new Set(['boolean', 'date', 'datetime', 'time', 'upload', 'document', 'then', 'rest', 'user', 'users', 'auth', 'connect', 'files']);
/** What the tables of Strapi and of the plugins that come with it begin with. */
const STRAPI_TABLES = /^(?:strapi|admin_|up_|upload_|i18n_)/;
const ownAttribute = (name: string, i: Item): boolean =>
  !/^[a-z]\w*$/i.test(name) || column(name).startsWith('strapi') || STRAPI_OWN.has(column(name)) || (column(name) === 'status' && i.raw['options.draftAndPublish'] === true);

/**
 * Strapi makes the tables that connect two types from the name of the first table and more words. Long names are cut, by
 * Strapi 5 or by the database, so two of them can become one.
 */
const touches = (table: string, other: string): boolean => {
  const [a, b] = [table.toLowerCase(), other.toLowerCase()];
  return a === b || a.startsWith(`${b}_`) || b.startsWith(`${a}_`) || (Math.min(a.length, b.length) > 48 && a.slice(0, 48) === b.slice(0, 48));
};
const CONNECTED = new Set(['relation', 'component', 'dynamiczone', 'media']);

/** A name as ACF saves it: without the numbers of rows, and the database does not tell capitals apart. */
const saved = (name: string): string => name.toLowerCase().replace(/_\d+(?=_)/g, '');

/**
 * Drupal refuses a field with the name of a base field, and modules add base fields of their own. It puts `field_` before
 * the names that people choose, and `body` and `comment` are fields of core. Names have at most 32 characters.
 */
const freeInDrupal = (id: string): boolean => /^field\.storage\.[^.]+\.(?:field_.{1,26}|body|comment)$/.test(id);

/** What stands in the way of the proof `new name`, for anything added to this revision of this system. */
interface Before {
  /** A file of the old revision that cannot be read. */
  blind: boolean;
  ids: Set<string>;
  /** ACF: saved names and keys of all fields, and keys that a clone field copies. */
  meta: Set<string>;
  keys: Set<string>;
  cloned: Set<string>;
  /** ACF: blocks that a field group was shown for. */
  blocks: Set<string>;
  /** ACF: names of the fields that clone fields copy, or `undefined` when one of them cannot be found. */
  copies: string[] | undefined;
  /** Strapi: API names and tables. */
  apis: Set<string>;
  tables: string[];
}

const apiNames = (i: Item): string[] => ['info.singularName', 'info.pluralName', 'collectionName'].flatMap((k) => (typeof i.raw[k] === 'string' && i.raw[k] !== '' ? [i.raw[k] as string] : []));

/** The names of all fields that the clone fields of these groups copy, and of those that they copy in turn. */
function copiedNames(groups: Item[]): string[] | undefined {
  const byKey = new Map<string, Field[]>();
  for (const g of groups) {
    byKey.set(g.id, g.fields);
    for (const f of allFields(g.fields)) if (f.key !== undefined) byKey.set(f.key, [f]);
  }
  const todo = new Set(groups.flatMap((g) => allFields(g.fields)).flatMap(targetsOf));
  const names = new Set<string>();
  // A Set also visits what is added on the way.
  for (const key of todo) {
    const fields = byKey.get(key);
    if (!fields) return undefined;
    for (const [n] of metaNames(fields)) names.add(saved(n));
    for (const t of allFields(fields).flatMap(targetsOf)) todo.add(t);
  }
  return [...names];
}

function before(old: Side, now: Side): Before {
  const items = [...old.items.values()].flat();
  const acf = items.filter((i) => i.system === 'acf');
  const clones = [...acf, ...[...now.items.values()].flat().filter((i) => i.system === 'acf')].flatMap((i) => allFields(i.fields)).flatMap(targetsOf);
  return {
    blind: old.broken.size > 0,
    ids: new Set(old.items.keys()),
    meta: new Set(acf.flatMap((i) => metaNames(i.fields).map(([n]) => saved(n)))),
    keys: new Set(acf.flatMap((i) => allFields(i.fields).flatMap((f) => (f.key === undefined ? [] : [f.key])))),
    cloned: new Set(clones),
    copies: copiedNames(acf),
    tables: items.flatMap((i) => (i.system === 'strapi' && typeof i.raw.collectionName === 'string' ? [i.raw.collectionName] : [])),
    blocks: new Set(acf.flatMap((i) => blocksOf(i) ?? [])),
    apis: new Set(items.filter((i) => i.system === 'strapi').flatMap(apiNames)),
  };
}

/** The blocks that a field group is for, when it is for blocks only. */
function blocksOf(i: Item): string[] | undefined {
  const rules = Array.isArray(i.raw.location) ? (i.raw.location as unknown[]).flat() : [];
  const blocks = rules.flatMap((r) => (isObj(r) && r.param === 'block' && r.operator === '==' && typeof r.value === 'string' && r.value !== 'all' ? [r.value] : []));
  return rules.length > 0 && blocks.length === rules.length ? blocks : undefined;
}

const NEW = 'new name';
const BLIND = 'A file of the old revision cannot be read, so the name may have been in use';
const UNDERSCORE = 'For every field, ACF also saves the key under the name with `_` before it, and WordPress has names of that form too';
const EXTENDS = 'It stands in src/extensions, where a file takes the place of the one that a plugin has';

const CLONES = 'It copies fields from elsewhere, which may be required or saved under a name that is in use';
const COPIED = 'A clone field may already save a value under that name';
/** Does a clone field save a value under this name? It may put its own name and those of the groups around it before it. */
const isCopied = (name: string, known: Before): boolean => known.copies === undefined || known.copies.some((c) => saved(name) === c || saved(name).endsWith(`_${c}`));
const hasClone = (fields: Field[]): boolean => allFields(fields).some((f) => f.facts.type?.[1] === 'clone');

/** Would an editor of existing content have to fill in something? Rows of a repeater or a layout do not exist yet. */
const demands = (f: Field): Field | undefined => (f.facts.required?.[1] ? f : f.facts.type?.[1] === 'group' ? (f.kids ?? []).map(demands).find(Boolean) : undefined);

/** A field that asks for a number of entries also when it is not required. An editor may fill that in, or refuse to save. */
const counts = (f: Field): boolean => (!['number', 'range'].includes(f.facts.type?.[1] ?? '') && f.facts.many?.[1] === true && Number(f.facts.limits.min?.value ?? 0) > 0) || (f.kids ?? []).some((k) => (k.noun === 'layout' ? Number(k.facts.limits.min?.value ?? 0) > 0 : f.facts.type?.[1] === 'group' && counts(k)));
const COUNTS = 'It asks for at least some entries, and content saved before has none';

// ---- Comparing fields

interface Of {
  item: Item;
  known: Before;
  add: Add;
  /** Saved names on the way to these fields, and keys of the fields around them. */
  meta: string;
  around: string[];
}

function addedField(g: Field, siblings: Field[], of: Of): void {
  const { item, known, add } = of;
  const owner = `${item.noun} ${show(item.label)}`;
  const it = `${cap(g.noun)} ${show(g.path)}`;
  if (g.noun === 'layout') return add('CM010', g.at, `${it} was added to ${owner}. A reader that knows the old layouts may not handle it.`);
  const needed = demands(g);
  if (needed) return add('CM011', g.at, `${it} was added to ${owner} ${needed === g ? 'as required' : `with the required field ${show(needed.path)}`}, so content saved before without a value fails on the next save.`);
  const why = ((): string | undefined => {
    if (known.blind) return BLIND;
    if (counts(g) || (g.facts.type?.[1] === 'dynamiczone' && g.facts.limits.min?.value !== undefined)) return COUNTS;
    if (item.system === 'strapi') {
      if (item.file.match(STRAPI_TYPE)?.[2] === 'extensions') return EXTENDS;
      if (ownAttribute(g.name, item)) return 'Strapi keeps that name for itself or does not take it';
      const table = item.raw.collectionName;
      if (CONNECTED.has(g.facts.type?.[1] ?? '') && typeof table === 'string' && known.tables.some((t) => t !== table && touches(table, t))) return 'Strapi makes a table for it, and one with that name may be there';
      return siblings.some((s) => column(s.name) === column(g.name)) ? 'Another field is saved under almost the same name' : undefined;
    }
    const inside = [g, ...allFields(g.kids ?? [])];
    if (`${of.meta}${g.name}`.startsWith('_')) return UNDERSCORE;
    if (hasClone([g])) return CLONES;
    if (metaNames([g], of.meta).some(([n]) => known.meta.has(saved(n)))) return 'ACF already saves a value under that name';
    if (metaNames([g], of.meta).some(([n]) => isCopied(n, known))) return COPIED;
    if (inside.some((f) => f.key !== undefined && known.keys.has(f.key))) return 'Its key was in use';
    if ([item.id, ...of.around].some((k) => known.cloned.has(k))) return 'A clone field copies the fields around it to another place';
    return undefined;
  })();
  if (why !== undefined) add('CM900', g.at, `${it} was added to ${owner}. ${why}, so the tool cannot tell that this is harmless.`);
  else add('CM004', g.at, `${it} was added to ${owner}.`, NEW);
}

function diffFields(was: Field[], now: Field[], of: Of): void {
  const { item, add } = of;
  const owner = `${item.noun} ${show(item.label)}`;
  const first = (l: Field[]): Map<string, Field> => new Map([...l].reverse().map((f) => [f.name, f]));
  const [a, b] = [first(was), first(now)];
  const gone = [...a.values()].filter((f) => !b.has(f.name));
  const fresh = [...b.values()].filter((f) => !a.has(f.name));
  const pairs: [Field, Field][] = [...a.values()].filter((f) => b.has(f.name)).map((f) => [f, b.get(f.name) as Field]);
  // Of two fields with one name only the first is compared.
  const whole = (l: Field[]): string => canon(l.map((f) => [f.name, f.raw, (f.kids ?? []).length]).sort((x, y) => (canon(x) < canon(y) ? -1 : 1)));
  if ((a.size < was.length || b.size < now.length) && whole(was) !== whole(now)) add('CM900', '', `${cap(owner)} has fields that share a name, and they changed. The tool cannot tell them apart.`);
  for (const f of gone) {
    const g = f.key === undefined ? undefined : fresh.find((x) => x.key === f.key);
    if (!g) {
      add('CM003', f.at, `${cap(f.noun)} ${show(f.path)} was removed from ${owner}.`);
      continue;
    }
    fresh.splice(fresh.indexOf(g), 1);
    add('CM005', g.at, `${cap(f.noun)} ${show(f.path)} was renamed to ${show(g.name)} (key ${show(f.key)} is the same). Content saved under the old name is not read under the new one.`);
    pairs.push([f, g]);
  }
  for (const g of fresh) addedField(g, was, of);
  // Where both sides of a relation are in one type and both say `inversedBy`, the first one owns the table.
  const pairedUp = (l: Field[]): string[] => l.filter((f) => f.facts.target?.[1] === item.id && f.raw.inversedBy !== undefined).map((f) => f.name);
  const [order, after] = [pairedUp(was), pairedUp(now)];
  if (item.system === 'strapi' && canon([...order].sort()) === canon([...after].sort()) && canon(order) !== canon(after)) add('CM900', ptr('attributes', after[0] as string), `The order of the relations of ${owner} with itself changed. It can decide which of them owns the table.`);
  for (const [f, g] of pairs) {
    const proceed = diffThing(item.system, f, g, `${g.noun} ${show(g.path)} of ${owner}`, g.at, add);
    if (!proceed) continue;
    const down = { ...of, meta: g.noun === 'layout' ? of.meta : `${of.meta}${g.name}_`, around: [...of.around, ...(g.key === undefined ? [] : [g.key])] };
    if (f.kids || g.kids) diffFields(f.kids ?? [], g.kids ?? [], down);
  }
}

// ---- Comparing revisions

interface Side {
  items: Map<string, Item[]>;
  broken: Map<string, string>;
  /** By file, where there is something odd in it. */
  odd: Map<string, string>;
}

/** `other` is the other revision: a file that should have been a content model there, and is not one here, is broken. */
function read(files: Record<string, string>, other: Record<string, string>): Side {
  const side: Side = { items: new Map(), broken: new Map(), odd: new Map() };
  for (const [path, text] of Object.entries(files)) {
    const r = readFile(path, text);
    const there = Object.hasOwn(other, path) ? readFile(path, other[path] as string) : undefined;
    const expected = there !== undefined && 'items' in there;
    if (r && 'items' in r) {
      for (const item of r.items) side.items.set(item.id, [...(side.items.get(item.id) ?? []), item]);
      if (r.odd && r.odd.length > 0) side.odd.set(path, canon([r.odd, r.items.map((i) => i.raw)]));
    } else if (r && (r.sure || expected)) side.broken.set(path, r.broken);
    else if (!r && expected) side.broken.set(path, 'it no longer looks like one');
  }
  return side;
}

/** Items with the same id, paired by the folder they are in. What is left over is paired when there is one of each: the folder moved. */
function pair(a: Item[], b: Item[]): [Item | undefined, Item | undefined][] {
  const out: [Item | undefined, Item | undefined][] = [];
  const [left, right] = [[...a], [...b]];
  for (const x of a) {
    const i = right.findIndex((y) => y.scope === x.scope);
    if (i < 0) continue;
    out.push([x, right[i]]);
    left.splice(left.indexOf(x), 1);
    right.splice(i, 1);
  }
  if (left.length === 1 && right.length === 1) out.push([left[0], right[0]]);
  else out.push(...left.map((x): [Item, undefined] => [x, undefined]), ...right.map((y): [undefined, Item] => [undefined, y]));
  return out;
}

/** `newBundle`: the content type or vocabulary that the field is on was added too, so no content exists there. */
function addedItem(n: Item, known: Before, newBundle: boolean, add: Add): void {
  const what = `${n.noun} ${show(n.label)}`;
  const Is = cap(what);
  if (n.facts.required?.[1] && !newBundle) return add('CM011', '', `${Is} was added as required, so content saved before without a value fails on the next save.`);
  // A field group joins content that is there already. A new content type or component has none.
  const needed = n.system === 'acf' ? n.fields.map(demands).find(Boolean) : undefined;
  if (needed && blocksOf(n)?.every((b) => !known.blocks.has(b))) return add('CM900', needed.at, `${Is} was added with the required field ${show(needed.path)}, for a block that had no field group. The tool cannot tell whether that block is in use.`);
  if (needed) return add('CM011', needed.at, `${Is} was added with the required field ${show(needed.path)}, so content saved before without a value fails on the next save.`);
  const why = ((): string | undefined => {
    if (known.blind) return BLIND;
    if (known.ids.has(n.id)) return 'Another folder had one with this id';
    if (n.system === 'strapi' && n.file.match(STRAPI_TYPE)?.[2] === 'extensions') return EXTENDS;
    if (n.system === 'strapi' && apiNames(n).some((x) => known.apis.has(x))) return 'Its API name or table was in use';
    if (n.system === 'strapi' && (n.fields.some((f) => ownAttribute(f.name, n)) || apiNames(n).some((x) => STRAPI_MODELS.has(column(x)) || STRAPI_TABLES.test(x.toLowerCase())))) return 'Strapi or one of its plugins keeps one of its names for itself, or does not take it';
    const table = n.raw.collectionName;
    if (n.system === 'strapi' && typeof table === 'string' && known.tables.some((t) => touches(table, t))) return 'Another table has, or may get, the name of its table';
    if (n.system === 'drupal' && n.id.startsWith('field.storage.') && !freeInDrupal(n.id)) return 'Drupal or a module may keep that name for itself';
    if (n.system === 'acf' && n.fields.some((f) => f.name.startsWith('_'))) return UNDERSCORE;
    if (n.system === 'acf' && n.fields.some(counts)) return COUNTS;
    if (n.system === 'acf' && hasClone(n.fields)) return CLONES;
    if (n.system === 'acf' && metaNames(n.fields).some(([x]) => isCopied(x, known))) return COPIED;
    if (n.system === 'acf' && metaNames(n.fields).some(([x]) => known.meta.has(saved(x)))) return 'ACF already saves a value under the name of one of its fields';
    if (n.system === 'acf' && allFields(n.fields).some((f) => f.key !== undefined && known.keys.has(f.key))) return 'The key of one of its fields was in use';
    return undefined;
  })();
  if (why !== undefined) return add('CM900', '', `${Is} was added. ${why}, so the tool cannot tell that this is harmless.`);
  add(n.rank === 'type' ? 'CM002' : 'CM004', '', `${Is} was added.`, NEW);
}

export interface ContentOptions {
  /** The numbers of a text that cannot be held exactly. */
  numbers?: (text: string, path: string) => string[];
  /** Some file that may be a content model could not be followed, so a name cannot be proven new. */
  unfollowed?: boolean;
}

/**
 * `oldFiles` and `newFiles`: path to text, for the files whose place says that they may be content models.
 */
export function diffContent(oldFiles: Record<string, string>, newFiles: Record<string, string>, { numbers = () => [], unfollowed = false }: ContentOptions = {}): Change[] {
  const old = read(oldFiles, newFiles);
  const now = read(newFiles, oldFiles);
  const out: Change[] = [];
  const adder = (file: string): Add => (rule, at, message, proof) => void out.push(change(rule, file, at, message, proof));

  for (const [p, why] of now.broken) if (own(oldFiles, p) !== newFiles[p]) adder(p)('CM902', '', `This file cannot be read as a content model: ${why}.`);
  for (const [p, why] of old.broken) if (own(newFiles, p) !== oldFiles[p] && !now.broken.has(p)) adder(p)('CM902', '', `The old revision of this file cannot be read as a content model: ${why}.`);

  const known = before(old, now);
  known.blind ||= unfollowed;
  for (const id of new Set([...old.items.keys(), ...now.items.keys()])) {
    for (const [w, n] of pair(old.items.get(id) ?? [], now.items.get(id) ?? [])) {
      const item = (n ?? w) as Item;
      const add = adder(item.file);
      const what = `${item.noun} ${show(item.label)}`;
      if (!n && w) {
        // Reported as unreadable, or explained by something larger that was removed.
        if (now.broken.has(w.file) || w.under.some((u) => old.items.has(u) && !now.items.has(u))) continue;
        if (now.items.has(id)) add('CM900', '', `${cap(what)} was removed here, and another folder still has one with this id. The tool cannot tell which one the site uses.`);
        else if (w.system === 'strapi' && w.file.match(STRAPI_TYPE)?.[2] === 'extensions') add('CM900', '', `${cap(what)} was removed from src/extensions, so the one of the plugin takes its place. The tool does not have that one.`);
        else add(w.rank === 'type' ? 'CM001' : 'CM003', '', `${cap(what)} was removed.`);
      } else if (n && !w) {
        // A new content type or vocabulary says enough about its new fields.
        const newBundle = n.under.some((u) => BUNDLE_ID.test(u) && !old.items.has(u) && now.items.has(u));
        // A new content type or vocabulary says enough about its new fields.
        if (newBundle && n.rank === 'field') continue;
        if (!old.broken.has(n.file)) addedItem(n, known, newBundle, add);
      } else if (n && w) {
        if (n.scope !== w.scope) add('CM900', '', `${cap(what)} moved here from ${w.file}. Another app, theme or module may have it now, and the tool cannot tell which one is used.`);
        if (diffThing(n.system, w, n, what, '', add)) diffFields(w.fields, n.fields, { item: n, known, add, meta: '', around: [] });
        if (canon(numbers(oldFiles[w.file] as string, w.file).sort()) !== canon(numbers(newFiles[n.file] as string, n.file).sort())) add('CM900', '', `${cap(what)} has numbers with more than 15 digits that changed. The tool cannot compare them exactly.`);
      }
    }
  }
  // A proof holds for one reading of a file. Where there are several, nothing is safe.
  const doubtful = new Set<string>();
  for (const [file, odd] of now.odd) if (old.odd.get(file) !== odd || out.some((c) => c.file === file)) doubtful.add(file);
  for (const file of old.odd.keys()) if (Object.hasOwn(newFiles, file) && !now.odd.has(file)) doubtful.add(file);
  for (const file of doubtful) adder(file)('CM900', '', 'This file is YAML with something that YAML readers take in different ways, such as a date without quotes. The tool cannot judge what the change means to every reader.');
  const said = new Set<string>();
  parsed.clear();
  return out.filter((c) => {
    if (c.class === 'safe' && doubtful.has(c.file)) return false;
    const key = JSON.stringify(c);
    return !said.has(key) && said.add(key);
  });
}
