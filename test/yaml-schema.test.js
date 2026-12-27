import assert from 'node:assert/strict';
import {test} from 'node:test';
import {findYamlSchema, matchesPatterns, parseSettings} from '../src/yaml-schema.ts';

const schema = {type: 'object', required: ['title']};
const reader = files => async path => {
    if (!Object.hasOwn(files, path)) throw new Error(`Missing ${path}`);
    return files[path];
};
const settings = schemas => ({'.vscode/settings.json': JSON.stringify({'yaml.schemas': schemas})});

test('a schema comment is resolved from the file and points at the working schema until import', async () => {
    const source = '\uFEFF# yaml-language-server: $schema=../schema/item.json\r\ntitle: a\r\n';
    const found = await findYamlSchema('data/item.yaml', source, reader({
        'schema/item.json': JSON.stringify(schema), ...settings({'./other.json': '*.yaml'})
    }));
    assert.deepEqual(found.schema, {id: 'schema/item.json', schema});
    assert.equal(found.source, source.replace('../schema/item.json', './.twpe/schema.json'));
    assert.equal(found.restore(found.source), source);
    assert.equal(found.restore(found.source.replace('title: a', 'title: b')), source.replace('title: a', 'title: b'));
    // A comment the user removed or rewrote in VSCode stays as they left it.
    for (const edited of ['title: b\n', '# yaml-language-server: $schema=./mine.json\n']) assert.equal(found.restore(edited), edited);
});

test('yaml.schemas in the folder settings supplies the schema and leaves the text alone', async () => {
    const files = {'.vscode/settings.json': `{
        // comment
        "note": "http://example.com/*,}*/", /* block */
        "yaml.schemas": {"./schema/a.json": ["data/*.yaml", "!data/skip.yaml",], "https://example.com/b.json": "b.yml"},
    }`, 'schema/a.json': JSON.stringify(schema)};
    const found = await findYamlSchema('data/item.yaml', 'title: a\n', reader(files));
    assert.deepEqual(found.schema, {id: 'schema/a.json', schema});
    assert.equal(found.source, 'title: a\n');
    assert.equal((await findYamlSchema('data/skip.yaml', '', reader(files))).schema, undefined);
    assert.deepEqual((await findYamlSchema('b.yml', '', reader(files))).schema,
        {id: 'https://example.com/b.json', schema: {$ref: 'https://example.com/b.json'}});
});

test('a schema that cannot be used is named, and nothing is reported when none is named', async () => {
    const comment = reference => `# yaml-language-server: $schema=${reference}\n`;
    const files = reader({'bad.json': '{', 'list.json': '[]', 'deep.json': `${'{"a":'.repeat(66)}1${'}'.repeat(66)}`,
        'wide.json': JSON.stringify({enum: Array(100000).fill(1)}), 'large.json': JSON.stringify({title: 'x'.repeat(1024 * 1024)})});
    for (const reference of ['missing.json', 'bad.json', 'list.json', 'deep.json', 'wide.json', 'large.json', '../outside.json', '/absolute.json', 'C:/drive.json']) {
        const found = await findYamlSchema('item.yaml', comment(reference), files);
        assert.equal(found.failed, reference);
        assert.equal(found.schema, undefined);
        assert.equal(found.source, comment(reference));
    }
    assert.equal((await findYamlSchema('a.yaml', '', reader({'.vscode/settings.json': '{'}))).failed, '.vscode/settings.json');
    const none = await findYamlSchema('a.yaml', 'a: 1\n', reader({}));
    assert.deepEqual([none.failed, none.schema, none.source], [undefined, undefined, 'a: 1\n']);
});

test('patterns follow the YAML extension', () => {
    for (const [pattern, path, expected] of [
        ['*.yaml', 'deep/down/a.yaml', true], ['data/*.yaml', 'data/a.yaml', true], ['data/*.yaml', 'data/x/a.yaml', false],
        ['/data/**/*.yaml', 'data/x/y/a.yaml', true], ['data/**', 'data/x/a.yaml', true], ['**/*.yaml', 'a.yaml', true],
        ['*.{yml,yaml}', 'a.yml', true], ['a?.yaml', 'ab.yaml', true], ['a.yaml', 'aXyaml', false], ['a.yaml', 'ba.yaml', false]
    ]) assert.equal(matchesPatterns(path, pattern), expected, `${pattern} ${path}`);
    assert.deepEqual(parseSettings('{"a": "// kept, ]",}'), {a: '// kept, ]'});
});
