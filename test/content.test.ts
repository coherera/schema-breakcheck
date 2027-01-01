import { describe, expect, it } from 'vitest';
import { diffContent } from '../src/content.js';
import type { Change } from '../src/types.js';
import { cli, Repo, type Json } from './helpers.js';

type Files = Record<string, unknown>;
const texts = (f: Files): Record<string, string> => Object.fromEntries(Object.entries(f).map(([p, v]) => [p, typeof v === 'string' ? v : JSON.stringify(v)]));
const diff = (a: Files, b: Files): Change[] => diffContent(texts(a), texts(b));
/** `RULE class pointer`, sorted. */
const brief = (c: Change[]): string[] => c.map((x) => `${x.rule} ${x.class} ${x.pointer}`.trim()).sort();

// ---- Strapi

const API = 'src/api/article/content-types/article/schema.json';
const title = { type: 'string' };
const strapi = (attributes: object, over: object = {}): object => ({ kind: 'collectionType', collectionName: 'articles', info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' }, options: { draftAndPublish: true }, attributes, ...over });
const st = (a: object, b: object): Change[] => diff({ [API]: strapi(a) }, { [API]: strapi(b) });
const attr = (a: object, b: object): string[] => brief(st({ t: a }, { t: b }));

describe('Strapi', () => {
  it('a removed field is breaking, and a new optional one is safe with a proof', () => {
    expect(brief(st({ t: title, body: title }, { t: title }))).toEqual(['CM003 breaking /attributes/body']);
    const added = st({ t: title }, { t: title, body: title });
    expect(brief(added)).toEqual(['CM004 safe /attributes/body']);
    expect(added[0]?.proof).toBe('new name');
  });

  it('a new required field is breaking', () => {
    expect(brief(st({}, { t: { ...title, required: true } }))).toEqual(['CM011 breaking /attributes/t']);
  });

  it('types', () => {
    expect(attr(title, { type: 'integer' })).toEqual(['CM006 breaking /attributes/t/type']);
    expect(attr(title, { type: 'text' })).toEqual(['CM007 warning /attributes/t/type']);
    expect(attr(title, { type: 'customField', customField: 'plugin::x.y' })).toEqual(['CM901 unknown /attributes/t/type']);
    expect(attr({ type: 'enumeration', enum: ['a'] }, title)).toEqual(['CM007 warning /attributes/t/type']);
  });

  it('values, relations, components, limits and names', () => {
    const e = (v: string[]): object => ({ type: 'enumeration', enum: v });
    expect(attr(e(['a', 'b']), e(['a', 'c']))).toEqual(['CM009 breaking /attributes/t/enum', 'CM010 warning /attributes/t/enum']);
    const rel = (relation: string, target = 'api::a.a'): object => ({ type: 'relation', relation, target });
    expect(attr(rel('oneToOne'), rel('oneToMany'))).toEqual(['CM013 breaking /attributes/t/relation']);
    expect(attr(rel('oneToOne'), rel('oneToOne', 'api::b.b'))).toEqual(['CM014 breaking /attributes/t/target']);
    // The same number of values on this side, and something else on the other.
    expect(attr(rel('oneToOne'), rel('manyToOne'))).toEqual(['CM900 unknown /attributes/t/relation']);
    expect(attr({ type: 'component', component: 'a.b', repeatable: false }, { type: 'component', component: 'a.b', repeatable: true })).toEqual(['CM013 breaking /attributes/t/repeatable']);
    expect(attr({ type: 'dynamiczone', components: ['a.b'] }, { type: 'dynamiczone', components: ['a.b', 'a.c'] })).toEqual(['CM010 warning /attributes/t/components']);
    expect(attr(title, { ...title, maxLength: 5 })).toEqual(['CM015 breaking /attributes/t/maxLength']);
    expect(attr({ ...title, maxLength: 5 }, title)).toEqual(['CM016 warning /attributes/t/maxLength']);
    expect(attr(title, { ...title, unique: true })).toEqual(['CM015 breaking /attributes/t/unique']);
    expect(attr(title, { ...title, private: true })).toEqual(['CM003 breaking /attributes/t/private']);
    expect(attr({ ...title, private: true }, title)).toEqual(['CM022 warning /attributes/t/private']);
    expect(attr({ ...title, required: true }, title)).toEqual(['CM012 warning /attributes/t/required']);
    expect(brief(diff({ [API]: strapi({}) }, { [API]: strapi({}, { info: { singularName: 'article', pluralName: 'posts', displayName: 'Article' } }) }))).toEqual(['CM017 breaking /info/pluralName']);
  });

  it('labels are safe, a default is a warning, and what is not understood is unknown', () => {
    expect(attr(title, { ...title, description: 'x' })).toEqual(['CM019 safe /attributes/t/description']);
    expect(attr(title, { ...title, default: 'x' })).toEqual(['CM020 warning /attributes/t/default']);
    for (const k of ['writable', 'visible', 'targetField', 'pluginOptions', 'column', 'something']) expect(attr(title, { ...title, [k]: false })).toEqual([`CM900 unknown /attributes/t/${k}`]);
  });

  it('a value in a form that the rules do not read is never passed over', () => {
    expect(attr({ ...title, required: 1 }, { ...title, required: 0 })).toEqual(['CM900 unknown /attributes/t/required']);
    expect(attr({ ...title, maxLength: 'many' }, { ...title, maxLength: 'few' })).toEqual(['CM900 unknown /attributes/t/maxLength']);
    expect(attr({ type: 'relation', relation: 'oneToOne', target: 'a', inversedBy: 'x' }, { type: 'relation', relation: 'oneToOne', target: 'a', inversedBy: 'y' })).toEqual(['CM900 unknown /attributes/t/inversedBy']);
  });

  it('nothing is safe when the name cannot be proven new', () => {
    expect(brief(st({ my_name: title }, { my_name: title, myName: title }))).toEqual(['CM900 unknown /attributes/myName']);
    const broken = { 'src/api/b/content-types/b/schema.json': '{' };
    expect(brief(diff({ [API]: strapi({}), ...broken }, { [API]: strapi({ t: title }), ...broken }))).toEqual(['CM900 unknown /attributes/t']);
    const ext = 'src/extensions/users-permissions/content-types/user/schema.json';
    expect(brief(diff({}, { [ext]: strapi({ t: title }) }))).toEqual(['CM900 unknown']);
    expect(brief(diff({ [ext]: strapi({ t: title }) }, {}))).toEqual(['CM900 unknown']);
    expect(brief(diff({ [ext]: strapi({}) }, { [ext]: strapi({ t: title }) }))).toEqual(['CM900 unknown /attributes/t']);
    // A second project in the repository has the id already, and a second type takes the API name.
    expect(brief(diff({ [`a/${API}`]: strapi({}) }, { [`a/${API}`]: strapi({}), [`b/${API}`]: strapi({}) }))).toEqual(['CM900 unknown']);
    expect(brief(diff({ [`a/${API}`]: strapi({}), [`b/${API}`]: strapi({}) }, { [`a/${API}`]: strapi({}) }))).toEqual(['CM900 unknown']);
    expect(brief(diff({ [API]: strapi({}) }, { [API]: strapi({}), 'src/api/b/content-types/b/schema.json': strapi({}) }))).toEqual(['CM900 unknown']);
  });

  it('a name that Strapi keeps for itself is not new', () => {
    for (const n of ['$price', 'my-name', 'id', 'documentId', 'createdAt', 'created_by', 'locale', 'meta', '__component', 'strapi_x', 'status']) expect(brief(st({}, { [n]: title }))).toEqual([`CM900 unknown /attributes/${n}`]);
    const plain = { options: { draftAndPublish: false } };
    expect(brief(diff({ [API]: strapi({}, plain) }, { [API]: strapi({ status: title }, plain) }))).toEqual(['CM004 safe /attributes/status']);
    expect(brief(diff({}, { [API]: strapi({ locale: title }) }))).toEqual(['CM900 unknown']);
    expect(brief(diff({}, { 'src/api/x/content-types/x/schema.json': strapi({}, { collectionName: 'xs', info: { singularName: 'date-time', pluralName: 'date-times' } }) }))).toEqual(['CM900 unknown']);
  });

  it('a table that another type may have or get is not new', () => {
    const type = (name: string, collectionName: string, attributes: object = {}): Files => ({ [`src/api/${name}/content-types/${name}/schema.json`]: strapi(attributes, { collectionName, info: { singularName: name, pluralName: `${name}-list` } }) });
    const added = (collectionName: string): string[] => brief(diff(type('a', 'articles'), { ...type('a', 'articles'), ...type('b', collectionName) }));
    expect(added('pages')).toEqual(['CM002 safe']);
    for (const no of ['Articles', 'articles_tags_links', 'files', 'up_users', 'strapi_x']) expect(added(no)).toEqual(['CM900 unknown']);
    const long = 'x'.repeat(50);
    expect(brief(diff(type('a', `${long}1`), { ...type('a', `${long}1`), ...type('b', `${long}2`) }))).toEqual(['CM900 unknown']);
    // The same the other way round: the relation makes the table.
    const tags = { tags: { type: 'relation', relation: 'manyToMany', target: 'api::b.b' } };
    const with_ = (table: string): string[] => brief(diff({ ...type('a', 'articles'), ...type('b', table) }, { ...type('a', 'articles', tags), ...type('b', table) }));
    expect(with_('tags')).toEqual(['CM004 safe /attributes/tags']);
    expect(with_('articles_tags_links')).toEqual(['CM900 unknown /attributes/tags']);
  });

  it('content types and components', () => {
    expect(brief(diff({ [API]: strapi({}) }, {}))).toEqual(['CM001 breaking']);
    expect(brief(diff({}, { [API]: strapi({ t: { ...title, required: true } }) }))).toEqual(['CM002 safe']);
    const part = { collectionName: 'c', info: { displayName: 'Seo' }, attributes: { t: title } };
    expect(brief(diff({ 'src/components/shared/seo.json': part }, {}))).toEqual(['CM001 breaking']);
  });

  it('a file that stops being readable is reported, not taken as removed', () => {
    expect(brief(diff({ [API]: strapi({}) }, { [API]: '{' }))).toEqual(['CM902 unknown']);
    expect(brief(diff({ [API]: strapi({}) }, { [API]: { hello: 1 } }))).toEqual(['CM902 unknown']);
    expect(brief(diff({ [API]: '{' }, { [API]: strapi({}) }))).toEqual(['CM902 unknown']);
    expect(brief(diff({ [API]: '{' }, { [API]: '{' }))).toEqual([]);
  });

  it('a key with the name of something in JavaScript is a key', () => {
    const a = (n: number): string => `{"__proto__":{"x":${n}},"attributes":{"__proto__":{"type":"string","__proto__":{"x":${n}}},"constructor":{"type":"string"}}}`;
    expect(brief(diffContent({ [API]: a(1) }, { [API]: a(2) }))).toEqual(['CM900 unknown /__proto__', 'CM900 unknown /attributes/__proto__/__proto__']);
    const g = (n: number): string => `{"key":"group_1","title":"t","fields":[],"__proto__":{"x":${n}}}`;
    expect(brief(diffContent({ [ACF]: g(1) }, { [ACF]: g(2) }))).toEqual(['CM900 unknown /__proto__']);
  });

  it('a file that is nested without end is not read', () => {
    const deep = (n: number, title: string): string => `{"key":"group_1","title":"${title}","fields":${'[{"key":"field_1","name":"a","type":"group","sub_fields":'.repeat(n)}[]${'}]'.repeat(n)}}`;
    expect(brief(diffContent({ [ACF]: deep(50, 'a') }, { [ACF]: deep(50, 'b') }))).toEqual(['CM019 safe /title']);
    expect(brief(diffContent({ [ACF]: deep(1, 'a') }, { [ACF]: deep(20000, 'b') }))).toEqual(['CM902 unknown']);
  });

  it('a $schema that helps an editor does not hide the model', () => {
    const a = (required: boolean): object => strapi({ t: { ...title, required } }, { $schema: 'https://example.com/strapi.json' });
    expect(brief(diff({ [API]: a(false) }, { [API]: a(true) }))).toEqual(['CM011 breaking /attributes/t/required']);
  });

  it('the order of two relations of a type with itself', () => {
    const to = (inversedBy: string): object => ({ type: 'relation', relation: 'manyToMany', target: 'api::article.article', inversedBy });
    const [x, y] = [to('y'), to('x')];
    expect(brief(st({ x, y }, { y, x }))).toEqual(['CM900 unknown /attributes/y']);
    expect(brief(st({ x, t: title }, { t: title, x }))).toEqual([]);
  });

  it('numbers that cannot be held exactly', () => {
    const a = `{"attributes":{"t":{"type":"biginteger","max":9007199254740992}}}`;
    expect(brief(diffContent({ [API]: a }, { [API]: a.replace('92}', '93}') }, { numbers: (t) => t.match(/\d{16,}/g) ?? [] }))).toEqual(['CM900 unknown']);
  });
});

// ---- Advanced Custom Fields

const ACF = 'acf-json/group_1.json';
const text = { key: 'field_1', label: 'Title', name: 'title', type: 'text' };
const group = (fields: object[], over: object = {}): object => ({ key: 'group_1', title: 'Page', fields, location: [], ...over });
const acf = (a: object[], b: object[]): Change[] => diff({ [ACF]: group(a) }, { [ACF]: group(b) });
const field = (a: object, b: object): string[] => brief(acf([{ ...text, ...a }], [{ ...text, ...b }]));

describe('Advanced Custom Fields', () => {
  it('removed, renamed, added', () => {
    expect(brief(acf([text], []))).toEqual(['CM003 breaking /fields/title']);
    expect(brief(acf([text], [{ ...text, name: 'headline' }]))).toEqual(['CM005 breaking /fields/headline']);
    expect(brief(acf([], [text]))).toEqual(['CM004 safe /fields/title']);
    expect(brief(acf([], [{ ...text, required: 1 }]))).toEqual(['CM011 breaking /fields/title']);
  });

  it('a required field inside a new group is breaking, and inside a new repeater it is not', () => {
    const box = (type: string): object => ({ key: 'field_2', name: 'box', type, sub_fields: [{ ...text, required: 1 }] });
    expect(brief(acf([], [box('group')]))).toEqual(['CM011 breaking /fields/box']);
    expect(brief(acf([], [box('repeater')]))).toEqual(['CM004 safe /fields/box']);
  });

  it('what ACF writes in two ways is no change', () => {
    const a = { required: 0, multiple: 0, maxlength: '', min: 0, instructions: '', allow_null: 0, wrapper: { width: '', class: '' } };
    expect(field(a, { required: false, maxlength: 0, min: '', wrapper: { class: '', width: '' } })).toEqual([]);
    expect(brief(diff({ [ACF]: group([text], { modified: 1, show_in_rest: 0 }) }, { [ACF]: group([text], { modified: 2 }) }))).toEqual([]);
  });

  it('settings', () => {
    expect(field({}, { type: 'number' })).toEqual(['CM006 breaking /fields/title/type']);
    expect(field({}, { type: 'textarea' })).toEqual(['CM007 warning /fields/title/type']);
    expect(field({ type: 'select', choices: { a: 'A' } }, { type: 'radio', choices: { a: 'A' } })).toEqual(['CM008 warning /fields/title/type']);
    // A range has bounds of its own.
    expect(field({ type: 'number' }, { type: 'range' })).toEqual(['CM006 breaking /fields/title/type']);
    expect(field({}, { required: 1 })).toEqual(['CM011 breaking /fields/title/required']);
    expect(field({ type: 'post_object', multiple: 0 }, { type: 'post_object', multiple: 1 })).toEqual(['CM013 breaking /fields/title/multiple']);
    expect(field({ type: 'relationship', post_type: ['a'] }, { type: 'relationship', post_type: ['b'] })).toEqual(['CM009 breaking /fields/title/post_type', 'CM010 warning /fields/title/post_type']);
    expect(field({ type: 'image', return_format: 'array' }, { type: 'image', return_format: 'url' })).toEqual(['CM018 breaking /fields/title/return_format']);
    // ACF writes these two into every repeater when it is upgraded.
    expect(field({}, { pagination: 0, rows_per_page: 20 })).toEqual(['CM019 safe /fields/title/rows_per_page']);
    // Without the key, what ACF does is not known.
    expect(field({ type: 'image' }, { type: 'image', return_format: 'url' })).toEqual(['CM900 unknown /fields/title/return_format']);
    expect(field({}, { maxlength: '9' })).toEqual(['CM015 breaking /fields/title/maxlength']);
    expect(field({}, { label: 'Headline', instructions: 'x' })).toEqual(['CM019 safe /fields/title/instructions']);
    expect(field({}, { default_value: 'x' })).toEqual(['CM020 warning /fields/title/default_value']);
  });

  it('labels of choices matter when readers get them', () => {
    const select = (label: string, format: string): object => ({ type: 'select', choices: { a: label }, return_format: format });
    expect(field(select('A', 'value'), select('B', 'value'))).toEqual(['CM019 safe /fields/title/choices']);
    expect(field(select('A', 'label'), select('B', 'label'))).toEqual(['CM021 warning /fields/title/choices']);
    expect(field(select('A', 'array'), select('B', 'array'))).toEqual(['CM021 warning /fields/title/choices']);
  });

  it('a key, code, and places are not judged', () => {
    expect(field({}, { key: 'field_9' })).toEqual(['CM900 unknown /fields/title/key']);
    for (const k of ['conditional_logic', 'pagination', 'allow_in_bindings', 'esc_html', 'library', 'something']) expect(field({}, { [k]: 1 })).toEqual([`CM900 unknown /fields/title/${k}`]);
    expect(brief(diff({ [ACF]: group([]) }, { [ACF]: group([], { location: [[1]] }) }))).toEqual(['CM900 unknown /location']);
  });

  it('flexible content', () => {
    const flex = (...layouts: string[]): object => ({ key: 'field_3', name: 'body', type: 'flexible_content', layouts: layouts.map((n) => ({ key: `layout_${n}`, name: n, sub_fields: [] })) });
    expect(brief(acf([flex('a')], [flex('a', 'b')]))).toEqual(['CM010 warning /fields/body/layouts/b']);
    expect(brief(acf([flex('a', 'b')], [flex('a')]))).toEqual(['CM003 breaking /fields/body/layouts/b']);
    const shown = (display: string): object => ({ key: 'field_3', name: 'body', type: 'flexible_content', layouts: [{ key: 'layout_a', name: 'a', display, sub_fields: [] }] });
    expect(brief(acf([shown('row')], [shown('block')]))).toEqual(['CM019 safe /fields/body/layouts/a/display']);
    // On a clone field it decides how the values are saved and given out.
    expect(field({ type: 'clone', layout: 'table' }, { type: 'clone', layout: 'block' })).toEqual(['CM900 unknown /fields/title/layout']);
    expect(field({ type: 'clone', display: 'seamless' }, { type: 'clone', display: 'group' })).toEqual(['CM900 unknown /fields/title/display']);
  });

  it('nothing is safe when the name is saved already, or copied elsewhere', () => {
    const hero = { key: 'field_h', name: 'hero', type: 'group', sub_fields: [{ key: 'field_t', name: 'title', type: 'text' }] };
    expect(brief(acf([hero], [hero, { key: 'field_n', name: 'hero_title', type: 'text' }]))).toEqual(['CM900 unknown /fields/hero_title']);
    const other = { 'acf-json/group_2.json': { key: 'group_2', title: 'Other', fields: [text] } };
    expect(brief(diff({ ...other, [ACF]: group([]) }, { ...other, [ACF]: group([{ ...text, key: 'field_n' }]) }))).toEqual(['CM900 unknown /fields/title']);
    expect(brief(diff(other, { ...other, [ACF]: group([{ ...text, key: 'field_n' }]) }))).toEqual(['CM900 unknown']);
    const clone = { 'acf-json/group_3.json': { key: 'group_3', title: 'Copy', fields: [{ key: 'field_c', name: 'c', type: 'clone', clone: ['group_1'] }] } };
    expect(brief(diff({ ...clone, [ACF]: group([]) }, { ...clone, [ACF]: group([text]) }))).toEqual(['CM900 unknown /fields/title']);
  });

  it('names that ACF or WordPress may have saved already', () => {
    const rows = { key: 'field_r', name: 'rows', type: 'repeater', sub_fields: [{ key: 'field_s', name: 'sub', type: 'text' }] };
    for (const name of ['_title', 'Title', 'rows_0_sub', 'ROWS_12_sub']) expect(brief(acf([text, rows], [text, rows, { key: 'field_n', name, type: 'text' }]))).toEqual([`CM900 unknown /fields/${name}`]);
    expect(brief(diff({}, { [ACF]: group([{ ...text, name: '_thumbnail_id' }]) }))).toEqual(['CM900 unknown']);
  });

  it('a clone field brings fields that are not in the file', () => {
    const lib = { 'acf-json/group_2.json': { key: 'group_2', title: 'Lib', fields: [{ key: 'field_t', name: 'label', type: 'text', required: 1 }] } };
    const clone = (target: string): object => ({ key: 'field_c', name: 'hero', type: 'clone', clone: [target] });
    const add = (a: object[], b: object[]): string[] => brief(diff({ ...lib, [ACF]: group(a) }, { ...lib, [ACF]: group(b) }));
    expect(add([], [clone('field_t')])).toEqual(['CM900 unknown /fields/hero']);
    expect(add([], [{ key: 'field_g', name: 'g', type: 'repeater', sub_fields: [clone('field_t')] }])).toEqual(['CM900 unknown /fields/g']);
    expect(brief(diff(lib, { ...lib, [ACF]: group([clone('group_2')]) }))).toEqual(['CM900 unknown']);
    // One that was there saves values under the names that it copies, with or without its own name before them.
    const fresh = (name: string): object => ({ key: 'field_n', name, type: 'text' });
    for (const target of ['field_t', 'group_2']) {
      for (const name of ['label', 'hero_label']) expect(add([clone(target)], [clone(target), fresh(name)])).toEqual([`CM900 unknown /fields/${name}`]);
      expect(add([clone(target)], [clone(target), fresh('other')])).toEqual(['CM004 safe /fields/other']);
    }
    // Not in these files, so its names are not known.
    expect(add([clone('field_php')], [clone('field_php'), fresh('other')])).toEqual(['CM900 unknown /fields/other']);
    // A clone of a clone, and one that goes round.
    const two = { key: 'field_d', name: 'd', type: 'clone', clone: ['field_c', 'field_d'] };
    expect(add([clone('field_t'), two], [clone('field_t'), two, fresh('d_hero_label')])).toEqual(['CM900 unknown /fields/d_hero_label']);
  });

  it('the first choice is the default when there is no other', () => {
    const pick = (order: string[], over: object = {}): object => ({ type: 'radio', choices: Object.fromEntries(order.map((c) => [c, c])), ...over });
    expect(field(pick(['a', 'b']), pick(['b', 'a']))).toEqual(['CM020 warning /fields/title/choices']);
    expect(field(pick(['a']), pick(['b', 'a']))).toEqual(['CM010 warning /fields/title/choices', 'CM020 warning /fields/title/choices']);
    for (const over of [{ default_value: 'a' }, { allow_null: 1 }, { type: 'checkbox' }, { type: 'select', multiple: 1 }]) expect(field(pick(['a', 'b'], over), pick(['b', 'a'], over))).toEqual([]);
  });

  it('a title is a name for readers of GraphQL', () => {
    const g = (title: string, over: object): Files => ({ [ACF]: group([], { title, ...over }) });
    const both = (over: object): string[] => brief(diff(g('A', over), g('B', over)));
    expect(both({})).toEqual(['CM019 safe /title']);
    expect(both({ show_in_graphql: 1 })).toEqual(['CM900 unknown /title']);
    expect(both({ show_in_graphql: 1, graphql_field_name: 'x' })).toEqual(['CM019 safe /title']);
  });

  it('a new field that asks for some entries is not surely harmless', () => {
    const rows = (type: string, min: number): object => ({ key: 'field_r', name: 'rows', type, min });
    for (const t of ['repeater', 'gallery', 'relationship', 'flexible_content']) {
      expect(brief(acf([], [rows(t, 1)]))).toEqual(['CM900 unknown /fields/rows']);
      expect(brief(acf([], [rows(t, 0)]))).toEqual(['CM004 safe /fields/rows']);
    }
    const flex = (min: number): object => ({ key: 'field_f', name: 'f', type: 'flexible_content', layouts: { a: { key: 'layout_a', name: 'a', min, sub_fields: [] } } });
    expect([0, 1].map((n) => brief(acf([], [flex(n)])))).toEqual([['CM004 safe /fields/f'], ['CM900 unknown /fields/f']]);
    expect(brief(acf([], [rows('number', 1)]))).toEqual(['CM004 safe /fields/rows']);
    expect(brief(acf([], [{ key: 'field_g', name: 'g', type: 'group', sub_fields: [rows('repeater', 1)] }]))).toEqual(['CM900 unknown /fields/g']);
    expect(brief(diff({}, { [ACF]: group([rows('gallery', 2)]) }))).toEqual(['CM900 unknown']);
    expect(brief(st({}, { c: { type: 'component', component: 'a.b', repeatable: true, min: 1 } }))).toEqual(['CM900 unknown /attributes/c']);
    expect(brief(st({}, { c: { type: 'dynamiczone', components: ['a.b'], min: 1 } }))).toEqual(['CM900 unknown /attributes/c']);
  });

  it('a model that moved to another place may belong to another app', () => {
    expect(brief(diff({ [`a/${API}`]: strapi({}) }, { [`b/${API}`]: strapi({}) }))).toEqual(['CM900 unknown']);
    expect(brief(diff({ 'x/acf-json/group_1.json': group([]) }, { 'y/acf-json/group_1.json': group([]) }))).toEqual(['CM900 unknown']);
    // The name of an ACF file means nothing.
    expect(brief(diff({ [ACF]: group([]) }, { 'acf-json/hero.json': group([]) }))).toEqual([]);
  });

  it('a new block may be new to content too, and it may not', () => {
    const on = (value: string): object => ({ location: [[{ param: 'block', operator: '==', value }]] });
    const added = { 'acf-json/group_2.json': group([{ ...text, required: 1 }], { key: 'group_2', ...on('acf/card') }) };
    expect(brief(diff({}, added))).toEqual(['CM900 unknown /fields/title']);
    const old = { [ACF]: group([], on('acf/card')) };
    expect(brief(diff(old, { ...old, ...added }))).toEqual(['CM011 breaking /fields/title']);
  });

  it('what ACF writes about its own file is not compared', () => {
    expect(field({ parent_repeater: 'field_1' }, {})).toEqual([]);
    expect(brief(diff({ [ACF]: group([], { local: 'json', local_file: '/a' }) }, { [ACF]: group([]) }))).toEqual([]);
  });

  it('fields that share a name', () => {
    const two = (n: number): object[] => [text, { ...text, key: 'field_2', maxlength: n }];
    expect(brief(acf(two(1), two(2)))).toEqual(['CM900 unknown']);
  });

  it('groups', () => {
    expect(brief(diff({ [ACF]: group([text]) }, {}))).toEqual(['CM001 breaking']);
    expect(brief(diff({}, { [ACF]: group([text]) }))).toEqual(['CM002 safe']);
    expect(brief(diff({}, { [ACF]: group([{ ...text, required: 1 }]) }))).toEqual(['CM011 breaking /fields/title']);
    expect(brief(diff({ [ACF]: group([], { show_in_rest: 1 }) }, { [ACF]: group([]) }))).toEqual(['CM003 breaking /show_in_rest']);
    // Post types that ACF saves in the same folder are not field groups.
    expect(diff({ 'acf-json/post_type_1.json': { key: 'post_type_1' } }, { 'acf-json/post_type_1.json': { key: 'post_type_1', title: 'x' } })).toEqual([]);
  });
});

// ---- Drupal

const D = 'config/sync';
const storage = (over: object = {}): string => JSON.stringify({ uuid: 'u1', id: 'node.field_a', field_name: 'field_a', entity_type: 'node', type: 'string', settings: { max_length: 255 }, cardinality: 1, ...over });
const inst = (over: object = {}): string => JSON.stringify({ uuid: 'u2', field_name: 'field_a', entity_type: 'node', bundle: 'page', label: 'A', required: false, settings: {}, field_type: 'string', ...over });
const S = `${D}/field.storage.node.field_a.yml`;
const F = `${D}/field.field.node.page.field_a.yml`;
const N = `${D}/node.type.page.yml`;
const dr = (path: string, a: string, b: string): string[] => brief(diffContent({ [path]: a }, { [path]: b }));

describe('Drupal', () => {
  it('storage', () => {
    expect(dr(S, storage(), storage({ type: 'integer' }))).toEqual(['CM006 breaking /type']);
    expect(dr(S, storage(), storage({ cardinality: -1 }))).toEqual(['CM013 breaking /cardinality']);
    expect(dr(S, storage({ cardinality: 3 }), storage({ cardinality: 2 }))).toEqual(['CM015 breaking /cardinality']);
    expect(dr(S, storage(), storage({ settings: { max_length: 100 } }))).toEqual(['CM015 breaking /settings/max_length']);
    const list = (v: unknown): string => storage({ type: 'list_string', settings: { allowed_values: v } });
    expect(dr(S, list([{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]), list([{ value: 'a', label: 'A' }]))).toEqual(['CM009 breaking /settings/allowed_values']);
    expect(dr(S, list([{ value: 'a', label: 'A' }]), list([{ value: 'a', label: 'X' }]))).toEqual(['CM021 warning /settings/allowed_values']);
    expect(dr(S, storage(), storage({ uuid: 'u9' }))).toEqual(['CM900 unknown /uuid']);
    expect(dr(S, storage(), storage({ translatable: false }))).toEqual(['CM900 unknown /translatable']);
    // What they name decides whether an import works, and their order means nothing.
    const needs = (dependencies: object): string => storage({ dependencies });
    expect(dr(S, needs({ module: ['a', 'b'] }), needs({ module: ['b', 'a'] }))).toEqual([]);
    expect(dr(S, needs({ module: ['a'] }), needs({ module: ['a', 'b'] }))).toEqual(['CM900 unknown /dependencies/module']);
    expect(dr(S, needs({}), needs({ config: ['x'] }))).toEqual(['CM900 unknown /dependencies/config']);
    expect(dr(S, storage(), needs({ enforced: { module: ['x'] } }))).toEqual(['CM900 unknown /dependencies/enforced']);
  });

  it('field', () => {
    expect(dr(F, inst(), inst({ required: true }))).toEqual(['CM011 breaking /required']);
    expect(dr(F, inst(), inst({ label: 'B' }))).toEqual(['CM021 warning /label']);
    expect(dr(F, inst(), inst({ description: 'B' }))).toEqual(['CM019 safe /description']);
    expect(dr(F, inst(), inst({ default_value: [1] }))).toEqual(['CM020 warning /default_value']);
    expect(dr(F, inst(), inst({ field_type: 'integer' }))).toEqual(['CM006 breaking /field_type']);
    expect(dr(F, inst(), inst({ settings: { prefix: '$' } }))).toEqual(['CM900 unknown /settings/prefix']);
    const ref = (b: unknown, negate?: boolean): string => inst({ settings: { handler: 'default', handler_settings: { target_bundles: b, ...(negate ? { negate } : {}) } } });
    expect(dr(F, ref({ a: 'a' }), ref({ b: 'b' }))).toEqual(['CM009 breaking /settings/handler_settings/target_bundles', 'CM010 warning /settings/handler_settings/target_bundles']);
    expect(dr(F, ref({ a: 'a' }), ref(null))).toEqual(['CM010 warning /settings/handler_settings/target_bundles']);
    // With negate the list says what is not allowed.
    expect(dr(F, ref({ a: 'a' }, true), ref({ a: 'a', b: 'b' }, true))).toEqual(['CM900 unknown /settings/handler_settings/target_bundles']);
  });

  it('YAML that readers take in different ways is unknown', () => {
    // Symfony reads a date without quotes as a number, and quoted as a text.
    const quoted = storage({ settings: { since: '2026-01-01' } });
    expect(dr(S, quoted.replace('"2026-01-01"', '2026-01-01'), quoted)).toEqual(['CM900 unknown']);
    // Nothing is safe in such a file.
    const b = (label: string): string => `uuid: u\nfield_name: field_a\nbundle: page\nentity_type: node\nlabel: ${label}\nextra: 2026-01-01\n`;
    expect(dr(F, b('A'), b('B'))).toEqual(['CM021 warning /label', 'CM900 unknown']);
    expect(dr(F, b('A'), b('A'))).toEqual([]);
    expect(brief(diffContent({}, { [F]: b('A') }))).toEqual(['CM900 unknown']);
  });

  it('added and removed', () => {
    const page = JSON.stringify({ type: 'page', name: 'Page' });
    expect(brief(diffContent({}, { [N]: page, [S]: storage(), [F]: inst({ required: true }) }))).toEqual(['CM002 safe', 'CM004 safe']);
    expect(brief(diffContent({ [N]: page }, { [N]: page, [F]: inst({ required: true }) }))).toEqual(['CM011 breaking']);
    expect(brief(diffContent({ [N]: page, [S]: storage(), [F]: inst() }, { [N]: page }))).toEqual(['CM003 breaking']);
    expect(brief(diffContent({ [N]: page, [F]: inst() }, {}))).toEqual(['CM001 breaking']);
    // A copy in another folder stays, or was there before.
    const both = { [N]: page, 'modules/custom/x/config/install/node.type.page.yml': page };
    expect(brief(diffContent(both, { [N]: page }))).toEqual(['CM900 unknown']);
    expect(brief(diffContent({ [N]: page }, both))).toEqual(['CM900 unknown']);
  });

  it('only a name with the prefix of Drupal is surely free', () => {
    const at = (name: string): string[] => brief(diffContent({}, { [`${D}/field.storage.node.${name}.yml`]: storage({ id: `node.${name}`, field_name: name }) }));
    for (const ok of ['field_b', 'body', 'comment']) expect(at(ok)).toEqual(['CM004 safe']);
    for (const no of ['title', 'status', 'price', `field_${'x'.repeat(27)}`]) expect(at(no)).toEqual(['CM900 unknown']);
  });

  it('media, block and paragraph types', () => {
    const para = `${D}/paragraphs.paragraphs_type.card.yml`;
    const type = JSON.stringify({ id: 'card', label: 'Card' });
    const on = inst({ required: true, entity_type: 'paragraph', bundle: 'card' });
    const at = `${D}/field.field.paragraph.card.field_a.yml`;
    expect(brief(diffContent({}, { [para]: type, [at]: on }))).toEqual(['CM002 safe']);
    expect(brief(diffContent({ [para]: type }, { [para]: type, [at]: on }))).toEqual(['CM011 breaking']);
    expect(brief(diffContent({ [para]: type, [at]: on }, {}))).toEqual(['CM001 breaking']);
    expect(brief(diffContent({}, { [`${D}/media.type.image.yml`]: JSON.stringify({ id: 'image' }) }))).toEqual(['CM002 safe']);
  });

  it('Drupal core that is committed along is not the model of the site', () => {
    expect(diffContent({ 'web/core/modules/book/config/optional/node.type.book.yml': 'type: book\n' }, {})).toEqual([]);
  });

  it('what is not a content model is left alone', () => {
    for (const p of [`${D}/language/fr/field.field.node.page.field_a.yml`, 'web/modules/contrib/x/config/install/node.type.page.yml', `${D}/node.type.page.yml`]) expect(diff({ [p]: 'label: a\n' }, { [p]: 'label: b\n' })).toEqual([]);
    expect(diff({ 'src/components/Button/meta.json': '{' }, { 'src/components/Button/meta.json': '{ ' })).toEqual([]);
    expect(diff({ 'src/components/a/b.json': { attributes: { x: 1 } } }, {})).toEqual([]);
    expect(diff({ 'x/acf-json/a.json': { type: 'object' } }, {})).toEqual([]);
    expect(diff({ [API]: { $schema: 'https://json-schema.org/draft-07/schema', attributes: {} } }, {})).toEqual([]);
  });
});

// ---- In a repository

describe('check', () => {
  const check = async (repo: Repo): Promise<Json> => JSON.parse((await cli(repo.dir, 'check', '--base', 'HEAD~1', '--format', 'json')).out) as Json;

  it('a uuid that looks like a long number is text', async () => {
    const uuid = '12345678-1234-1234-1234-123456789012';
    const at = `${D}/field.field.node.page.field_a.yml`;
    const repo = new Repo().write(at, `uuid: ${uuid}\nfield_name: field_a\nbundle: page\nentity_type: node\n`);
    repo.commit();
    repo.write(at, `uuid: '${uuid}'\nfield_name: field_a\nbundle: page\nentity_type: node\n`).commit();
    expect((await check(repo)).changes).toEqual([]);
  });

  it('compares the three systems, and counts their files', async () => {
    const repo = new Repo().write(API, strapi({ t: title })).write(ACF, group([text])).write(S, storage());
    repo.commit();
    repo.write(API, strapi({})).write(ACF, group([])).write(S, storage({ cardinality: -1 })).commit();
    const r = await check(repo);
    expect(r.changes.map((c) => c.rule).sort()).toEqual(['CM003', 'CM003', 'CM013']);
    expect([r.found, r.checked, r.result]).toEqual([3, 3, 'breaking']);
  });

  it('a rewritten file gives no finding', async () => {
    const repo = new Repo().write(API, strapi({ t: title }));
    repo.commit();
    repo.write(API, JSON.stringify(strapi({ t: title }))).commit();
    const r = await check(repo);
    expect([r.changes, r.result, r.checked]).toEqual([[], 'safe', 1]);
  });

  it('a file that became a link or broken is unknown, and an addition beside it is not safe', async () => {
    const repo = new Repo().write(API, strapi({})).write(ACF, group([]));
    repo.commit();
    repo.write(API, '{').commit();
    const r = await check(repo);
    expect(r.changes.map((c) => c.rule)).toEqual(['CM902']);
    expect([r.found, r.checked]).toEqual([2, 1]);
  });

  it('a content model that becomes a JSON Schema is reported as gone', async () => {
    const repo = new Repo().write(API, strapi({ t: title }));
    repo.commit();
    repo.write(API, { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' }).commit();
    expect((await check(repo)).changes.map((c) => c.rule)).toContain('CM902');
  });

  it('the types of a Drupal module are not a JSON Schema, and a JSON Schema beside them is', async () => {
    const types = (label: string): string => `x.settings:\n  type: config_object\n  label: ${label}\n  mapping:\n    a:\n      type: string\n`;
    const at = 'modules/x/config/schema/x.schema.yml';
    const repo = new Repo().write(at, types('A'));
    repo.commit();
    repo.write(at, types('B')).commit();
    expect([(await check(repo)).result, (await check(repo)).changes]).toEqual(['no-files', []]);
    const other = new Repo().write(at, 'type: object\nproperties:\n  a:\n    type: string\n');
    other.commit();
    other.write(at, 'type: object\nproperties:\n  a:\n    type: integer\n').commit();
    expect((await check(other)).result).toBe('breaking');
    // No type at the top: every entry looks like one of Drupal's, but for the names of the keywords.
    const bare = new Repo().write(at, 'items:\n  type: string\n');
    bare.commit();
    bare.write(at, 'items:\n  type: integer\n').commit();
    expect((await check(bare)).result).toBe('breaking');
  });

  it('a repository with none of the three is answered as before', async () => {
    const repo = new Repo().write('src/components/Button/strings.json', { attributes: 'x' }).write('config/sync/system.site.yml', 'name: a\n');
    repo.commit();
    repo.write('src/components/Button/strings.json', '{').write('config/sync/system.site.yml', 'name: b\n').commit();
    const r = await check(repo);
    expect([r.result, r.found, r.changes]).toEqual(['no-files', 0, []]);
  });
});
