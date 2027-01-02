import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {extensionIntegrity, importSb3, lockPublishedExtension} from '@kubohiroya/sb3-toolchain';
import {blockPaletteCommentReference, formatBlockPaletteComment} from '@kubohiroya/sb3-toolchain/browser';
import {followProjectFolder, mountProjectFolder, projectFolderActions} from '../dist/index.js';

const stringify = value => `${JSON.stringify(value, null, 2)}\n`;
const md5 = data => createHash('md5').update(data).digest('hex');
const bytes = text => new TextEncoder().encode(text);
const svg = color => bytes(`<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${color}"/></svg>`);
const reference = (name, data) => ({name, assetId: md5(data), md5ext: `${md5(data)}.svg`, dataFormat: 'svg'});
const red = svg('red'), blue = svg('blue'), green = svg('green');

// An in-memory folder with the File System Access calls the session uses.
function folder(project, assets, {embedded = {formatVersion: 1, extensions: []}, scripts = [], palette, manifest = {}, states} = {}) {
    let clock = 1_000;
    const entry = data => ({data, lastModified: clock++});
    const root = new Map([
        ['project.source.json', entry(bytes(stringify(project)))],
        ['embedded-extensions.json', entry(bytes(stringify(embedded)))],
        ['sb3-source.json', entry(bytes(stringify({formatVersion: palette ? 2 : 1, project: 'project.source.json', note: 'kept',
            embeddedExtensions: 'embedded-extensions.json', assetsDirectory: 'assets',
            archiveEntries: ['project.json', ...assets.map(([name]) => name)],
            ...palette ? {blockPalette: 'block-palette.json'} : {}, ...manifest})))]
    ]);
    if (palette) root.set('block-palette.json', entry(bytes(stringify(palette))));
    const assetFiles = new Map(assets.map(([name, data]) => [name, entry(data)]));
    const extensionFiles = new Map(scripts.map(([name, data]) => [name, entry(data)]));
    // actor-states/ exists only when the folder has documents or a save creates it.
    let stateFiles = states ? new Map(states.map(([name, data]) => [name, entry(data)])) : null;
    const log = [];
    const failures = new Set();
    const aborts = new Set();
    const directory = (files, prefix) => ({
        kind: 'directory',
        async getFileHandle(name, options = {}) {
            if (!files.has(name)) {
                if (!options.create) throw new DOMException('missing', 'NotFoundError');
                files.set(name, entry(new Uint8Array()));
            }
            return {
                kind: 'file', name,
                async getFile() {
                    const file = files.get(name);
                    if (!file) throw new DOMException('missing', 'NotFoundError');
                    return new File([file.data], name, {lastModified: file.lastModified});
                },
                async createWritable() {
                    let pending = new Uint8Array();
                    // Like Chromium, an open writable keeps its data in a swap file beside the file until it closes.
                    const swap = `${name}.crswap`;
                    files.set(swap, entry(new Uint8Array()));
                    return {
                        async write(data) {pending = new Uint8Array(data);},
                        async close() {
                            files.delete(swap);
                            if (failures.has(prefix + name)) throw new DOMException('failed', 'InvalidStateError');
                            if (aborts.has(prefix + name)) throw new DOMException('stopped', 'AbortError');
                            files.set(name, entry(pending));
                            log.push(`write ${prefix}${name}`);
                        },
                        async abort() {files.delete(swap);}
                    };
                }
            };
        },
        async removeEntry(name) {
            files.delete(name);
            log.push(`remove ${prefix}${name}`);
        },
        values: () => [...files.keys()].map(name => ({kind: 'file', name}))[Symbol.iterator](),
        async getDirectoryHandle(name, options = {}) {
            if (name === 'assets') return directory(assetFiles, 'assets/');
            if (name === 'extensions') return directory(extensionFiles, 'extensions/');
            if (name === 'actor-states' && prefix === '') {
                if (!stateFiles && options.create) stateFiles = new Map();
                if (stateFiles) return directory(stateFiles, 'actor-states/');
            }
            throw new DOMException('missing', 'NotFoundError');
        }
    });
    const text = name => new TextDecoder().decode(root.get(name).data);
    return {directory: {...directory(root, ''), name: 'Folder'}, root, assetFiles, extensionFiles, log, failures, aborts,
        states: () => stateFiles && new Map([...stateFiles].map(([name, file]) => [name, new TextDecoder().decode(file.data)])),
        setState(name, text) {
            stateFiles ??= new Map();
            stateFiles.set(name, entry(bytes(text)));
        },
        project: () => JSON.parse(text('project.source.json')), manifest: () => JSON.parse(text('sb3-source.json')),
        palette: () => root.has('block-palette.json') ? JSON.parse(text('block-palette.json')) : null,
        embedded: () => JSON.parse(text('embedded-extensions.json'))};
}

function editor(initial, assetData) {
    let state = structuredClone(initial);
    const AssetType = {Sound: {name: 'Sound'}, ImageVector: {name: 'ImageVector'}, ImageBitmap: {name: 'ImageBitmap'},
        Font: {name: 'Font'}};
    const runtimeTargets = () => state.targets.map(target => ({
        id: target.runtimeId, isStage: target.isStage, isOriginal: true, getName: () => target.name,
        sprite: {costumes: (target.costumes ?? []).map(entry => ({asset: {assetId: entry.assetId, dataFormat: entry.dataFormat,
            data: assetData.get(entry.md5ext)}})), sounds: []}
    }));
    const stage = {};
    const vm = {
        runtime: {
            storage: {AssetType, addHelper() {},
                createAsset: (type, dataFormat, data) => ({assetId: md5(data), dataFormat, data})},
            get targets() {return runtimeTargets();},
            getTargetForStage: () => stage, on() {}, off() {}
        },
        on() {}, off() {}, quit() {},
        get assets() {
            return (state.customFonts ?? []).filter(font => !font.system && typeof font.md5ext === 'string').map(font => {
                const [assetId, dataFormat] = font.md5ext.split('.');
                return {assetId, dataFormat, data: assetData.get(font.md5ext)};
            });
        },
        async loadProject(text) {
            state = JSON.parse(text);
            state.targets.forEach((target, index) => {target.runtimeId = `id${index}`;});
        },
        toJSON: () => JSON.stringify({...state, targets: state.targets.map(({runtimeId: _, ...target}) => target)})
    };
    const status = {style: {}, dataset: {}, setAttribute() {}, remove() {}, isConnected: true, textContent: ''};
    const document = {
        defaultView: {showDirectoryPicker: () => assert.fail('Unexpected picker call'), setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
            addEventListener() {}, removeEventListener() {}},
        createElement: tag => tag === 'output' ? status : {style: {}, dataset: {}, setAttribute() {}, remove() {}, append() {},
            addEventListener() {}, children: []},
        addEventListener() {}, removeEventListener() {}, visibilityState: 'visible',
        body: {append() {}}
    };
    const host = {isProjectDirty: () => false, beforeLoad() {}, onOpened() {}, onSaved() {}};
    const mounted = mountProjectFolder({vm, document, host, autoReload: false});
    return {
        mounted, status, vm,
        edit(change) {change(state.targets);},
        editProject(change) {change(state);},
        snapshot() {return JSON.parse(vm.toJSON());},
        async save() {
            const before = status.textContent;
            projectFolderActions(vm).save();
            for (let index = 0; index < 50 && status.textContent === before; index++) await new Promise(resolve => setImmediate(resolve));
            const text = status.textContent;
            status.textContent = '';
            return text;
        }
    };
}

const sprite = (name, costumes, extra = {}) => ({isStage: false, name, variables: {}, lists: {}, broadcasts: {}, blocks: {},
    comments: {}, currentCostume: 0, costumes, sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100,
    direction: 90, draggable: false, rotationStyle: 'all around', ...extra});
const initialProject = () => ({targets: [
    {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0,
        costumes: [reference('backdrop', red)], sounds: [], volume: 100, layerOrder: 0, tempo: 60},
    sprite('Cat', [reference('cat', blue)], {folderOnly: 'Cat'})
], monitors: [], extensions: [], meta: {semver: '3.0.0'}});

test('saves system, web and file fonts alongside embedded and remote extensions', async t => {
    const project = initialProject();
    const first = bytes('first font file'), next = bytes('next font file');
    const firstName = `${md5(first)}.ttf`, nextName = `${md5(next)}.woff2`;
    const system = {system: true, family: 'A System Font', fallback: 'Sans Serif'};
    const web = {system: true, family: 'Roboto Mono', fallback: 'Serif',
        webFont: {provider: 'google-fonts', id: 'roboto-mono'}};
    const firstFile = {system: false, family: 'First Font', fallback: 'Sans Serif', md5ext: firstName};
    const nextFile = {system: false, family: 'Next Font', fallback: 'Serif', md5ext: nextName};
    const legacy = {system: false, family: 'Legacy without asset', fallback: 'Serif'};
    project.customFonts = [system, web, firstFile, legacy];
    project.extensions = ['embedded', 'remote'];
    project.extensionURLs = {embedded: 'embedded-extension:extensions/embedded.js', remote: 'https://example.org/remote.js'};
    const script = bytes('Scratch.extensions.register({});\n');
    const embedded = {formatVersion: 1, extensions: [
        {id: 'embedded', path: 'extensions/embedded.js', mediaType: 'text/javascript', parameters: [], encoding: 'base64'}
    ]};
    const disk = folder(project, [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue], [firstName, first]], {
        embedded, scripts: [['embedded.js', script]]
    });
    const {mounted, edit, editProject, save, snapshot} = editor(project, new Map([[firstName, first], [nextName, next]]));
    t.after(() => mounted.dispose());
    assert.equal(await mounted.openDirectory(disk.directory, () => true), 'opened');
    assert.equal(snapshot().extensionURLs.embedded, `data:text/javascript;base64,${Buffer.from(script).toString('base64')}`);

    edit(targets => {targets[1].name = 'Kitten';});
    await save();
    assert.deepEqual(disk.project().customFonts, [system, web, firstFile, legacy]);
    assert.deepEqual(disk.assetFiles.get(firstName).data, first);
    assert.ok(disk.manifest().archiveEntries.includes(firstName));

    editProject(state => {state.customFonts = [system, web, nextFile, legacy];});
    await save();
    assert.deepEqual(disk.project().customFonts, [system, web, nextFile, legacy]);
    assert.deepEqual(disk.assetFiles.get(nextName).data, next);
    assert.ok(disk.manifest().archiveEntries.includes(nextName));
    assert.ok(!disk.assetFiles.has(firstName));
    assert.ok(!disk.manifest().archiveEntries.includes(firstName));
    assert.deepEqual(disk.project().extensionURLs, project.extensionURLs);
    assert.deepEqual(disk.embedded(), embedded);
    assert.deepEqual(disk.extensionFiles.get('embedded.js').data, script);
});

const setup = async t => {
    const disk = folder(initialProject(), [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]]);
    const assetData = new Map([[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue], [`${md5(green)}.svg`, green]]);
    const app = editor(initialProject(), assetData);
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    return {disk, app};
};

test('a renamed sprite keeps its folder entry, and saving writes the project file only', async t => {
    const {disk, app} = await setup(t);
    app.edit(targets => {targets[1].name = 'Kitten';});
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write project.source.json']);
    assert.deepEqual(disk.project().targets.map(target => [target.name, target.folderOnly]), [['Stage', undefined], ['Kitten', 'Cat']]);
});

test('adds a sprite with a new costume: the asset first, then the manifest and the project file', async t => {
    const {disk, app} = await setup(t);
    app.edit(targets => targets.push({...sprite('Dog', [reference('dog', green)]), runtimeId: 'dog'}));
    assert.equal(await app.save(), 'Project folder saved.');
    const name = `${md5(green)}.svg`;
    assert.deepEqual(disk.log, [`write assets/${name}`, 'write sb3-source.json', 'write project.source.json']);
    assert.deepEqual(disk.assetFiles.get(name).data, green);
    assert.deepEqual(disk.manifest().archiveEntries, ['project.json', `${md5(red)}.svg`, `${md5(blue)}.svg`, name]);
    assert.equal(disk.manifest().note, 'kept');
    assert.deepEqual(disk.project().targets.map(target => target.name), ['Stage', 'Cat', 'Dog']);
    // Saved again without edits, nothing is written and no external change is reported.
    disk.log.length = 0;
    assert.equal(await app.save(), 'No changes to save.');
    assert.deepEqual(disk.log, []);
});

test('removes a sprite and deletes the asset nothing refers to after the project file is written', async t => {
    const {disk, app} = await setup(t);
    app.edit(targets => targets.pop());
    assert.equal(await app.save(), 'Project folder saved.');
    const name = `${md5(blue)}.svg`;
    assert.deepEqual(disk.log, ['write sb3-source.json', 'write project.source.json', `remove assets/${name}`]);
    assert.equal(disk.assetFiles.has(name), false);
    assert.deepEqual(disk.manifest().archiveEntries, ['project.json', `${md5(red)}.svg`]);
});

test('a failed project write puts the manifest back and removes the new asset', async t => {
    const {disk, app} = await setup(t);
    let folder;
    t.after(followProjectFolder(app.vm, current => {folder = current;}));
    const manifest = disk.manifest();
    app.edit(targets => {targets[1].costumes.push(reference('cat2', green));});
    const pending = new Set(['project.source.json', 'sb3-source.json', `assets/${md5(green)}.svg`]);
    assert.deepEqual(folder.unsavedPaths(), pending);
    disk.failures.add('project.source.json');
    assert.match(await app.save(), /^Could not access the project folder/u);
    assert.equal(disk.assetFiles.has(`${md5(green)}.svg`), false);
    assert.deepEqual(disk.manifest(), manifest);
    assert.equal(disk.project().targets[1].costumes.length, 1);
    assert.deepEqual(folder.unsavedPaths(), pending);
    disk.failures.clear();
    disk.log.length = 0;
    assert.equal(await app.save(), 'Project folder saved.');
    assert.equal(disk.project().targets[1].costumes.length, 2);
    assert.deepEqual(folder.unsavedPaths(), new Set());
});

test('refuses a new costume whose data the Editor does not have', async t => {
    const {disk, app} = await setup(t);
    const missing = svg('black');
    app.edit(targets => {targets[1].costumes.push(reference('ghost', missing));});
    assert.match(await app.save(), /^This project or edit cannot be saved to a project folder yet/u);
    assert.deepEqual(disk.log, []);
});

const extension = (id, value = '元') => bytes(`// Name: ${id}\n// ID: ${id}\n// By: Fixture\n// Description: Test extension\n// License: MPL-2.0\n` +
    (id === 'second' ? '// Unsandboxed: optional\n' : '') +
    `Scratch.extensions.register(new class { getInfo() { return {id: '${id}', name: '${id}', blocks: []}; } value() { return '${value}'; } });\n`);
const ref = id => `embedded-extension:extensions/${id}.js`;
const dataUrl = data => `data:text/javascript;base64,${Buffer.from(data).toString('base64')}`;
const percentUrl = data => `data:text/javascript;charset=utf-8,${Array.from(data, byte =>
    `%${byte.toString(16).padStart(2, '0').toUpperCase()}`).join('')}`;
const toolchain = createRequire(import.meta.url).resolve('@kubohiroya/sb3-toolchain/package.json');
const cli = join(dirname(toolchain), 'dist', 'bin.js');

test('saves embedded and remote extensions with toolchain-compatible metadata and rollback', async t => {
    const ids = ['first', 'second', 'stable'];
    const scripts = new Map(ids.map(id => [`${id}.js`, extension(id)]));
    const api = bytes(stringify({formatVersion: 1, id: 'first', blocks: [], menus: []}));
    scripts.set('first.manifest.json', api);
    const remote = 'https://example.invalid/custom.js';
    const project = initialProject();
    project.extensions = [...ids, 'remote'];
    project.extensionURLs = {...Object.fromEntries(ids.map(id => [id, ref(id)])), remote};
    const embedded = {formatVersion: 1, extensions: ids.map(id => ({
        id, path: `extensions/${id}.js`, mediaType: 'text/javascript', parameters: id === 'second' ? ['charset=utf-8'] : [],
        encoding: id === 'second' ? 'percent' : 'base64',
        ...(id === 'second' ? {} : {source: {provider: 'github', repository: 'owner/extensions', ref: 'main',
            resolvedCommit: 'a'.repeat(40), artifact: `${id}.js`, integrity: extensionIntegrity(scripts.get(`${id}.js`)),
            ...(id === 'first' ? {apiManifest: {artifact: 'manifest.json', path: 'extensions/first.manifest.json',
                formatVersion: 1, integrity: extensionIntegrity(api)}} : {})}})
    })), extensionBundles: [{id: 'bundle', name: 'Bundle', members: ids, recoveryCapsule: true,
        sandboxedNotice: {en: 'The second extension has limited sandbox functionality.'}}]};
    const assets = [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]];
    const disk = folder(project, assets, {embedded, scripts: [...scripts]});
    const app = editor(project, new Map(assets));
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    assert.deepEqual(app.snapshot().extensionURLs, {
        first: dataUrl(scripts.get('first.js')), second: percentUrl(scripts.get('second.js')),
        stable: dataUrl(scripts.get('stable.js')), remote
    });
    const initialManifest = disk.root.get('embedded-extensions.json');
    const untouched = new Map(disk.extensionFiles);
    app.edit(targets => {targets[1].x += 1;});
    assert.equal(await app.save(), 'Project folder saved.');
    assert.equal(disk.root.get('embedded-extensions.json'), initialManifest);
    assert.deepEqual(disk.extensionFiles, untouched);

    const working = await mkdtemp(join(tmpdir(), 'tw-project-extension-'));
    t.after(() => rm(working, {recursive: true, force: true}));
    const source = join(working, 'source');
    await mkdir(join(source, 'assets'), {recursive: true});
    await mkdir(join(source, 'extensions'));
    const writeSource = async () => {
        for (const [prefix, files] of [['', disk.root], ['assets', disk.assetFiles], ['extensions', disk.extensionFiles]]) {
            await Promise.all([...files].map(([name, entry]) => writeFile(join(source, prefix, name), entry.data)));
        }
    };
    await writeSource();
    execFileSync(process.execPath, [cli, 'build', source, '--output', join(working, 'bundled.sb3')]);
    const replacement = extension('first', '変更済み');
    const added = extension('added');
    app.editProject(edited => {
        edited.extensions = ['first', 'stable', 'remote', 'added'];
        delete edited.extensionURLs.second;
        edited.extensionURLs.first = dataUrl(replacement);
        edited.extensionURLs.added = dataUrl(added);
    });
    disk.failures.add('project.source.json');
    assert.match(await app.save(), /^Could not access the project folder/u);
    assert.deepEqual(disk.extensionFiles.get('first.js').data, scripts.get('first.js'));
    assert.equal(disk.extensionFiles.has('added.js'), false);
    assert.deepEqual(disk.embedded(), embedded);
    disk.failures.clear();
    disk.log.length = 0;
    assert.match(await app.save(), /Removed source metadata for replaced extensions: first.*sb3-toolchain/u);
    assert.deepEqual(disk.log, ['write extensions/first.js', 'write extensions/added.js', 'write embedded-extensions.json',
        'write project.source.json', 'remove extensions/first.manifest.json', 'remove extensions/second.js']);
    assert.deepEqual(disk.embedded().extensionBundles, [
        {id: 'bundle', name: 'Bundle', members: ['first', 'stable'], recoveryCapsule: true}
    ]);
    assert.equal(disk.embedded().extensions[0].source, undefined);
    assert.deepEqual(disk.embedded().extensions[1], embedded.extensions[2]);
    assert.equal(disk.embedded().extensions[2].source, undefined);
    assert.deepEqual(disk.project().extensionURLs, {first: ref('first'), stable: ref('stable'), remote, added: ref('added')});
    assert.equal(await app.save(), 'No changes to save.');
    await writeSource();
    await rm(join(source, 'extensions', 'second.js'));
    await rm(join(source, 'extensions', 'first.manifest.json'));
    const archive = join(working, 'roundtrip.sb3');
    execFileSync(process.execPath, [cli, 'build', source, '--output', archive]);
    const unbundled = join(working, 'unbundled.sb3');
    execFileSync(process.execPath, [cli, 'extensions', 'unbundle', archive, 'bundle', '--output', unbundled, '--yes']);
    const imported = join(working, 'imported');
    await importSb3({inputPath: unbundled, outputDirectory: imported});
    assert.deepEqual(JSON.parse(await readFile(join(imported, 'project.source.json'), 'utf8')), disk.project());
    for (const [name, entry] of disk.extensionFiles) {
        assert.deepEqual(await readFile(join(imported, 'extensions', name)), Buffer.from(entry.data));
    }
    app.editProject(edited => {
        edited.extensions = ['stable', 'remote', 'added'];
        delete edited.extensionURLs.first;
    });
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.embedded().extensionBundles, []);
});

// Block palette settings (sb3-toolchain source format 2): the VM sees each setting as a comment; the folder keeps
// the comment as a reference and the settings in block-palette.json.
const catGroups = {formatVersion: 1, sprites: {Cat: {groups: ['events', 'control', 'pen']}}};
const paletteText = (document, target) => formatBlockPaletteComment(document, target);
const paletteComment = text => ({blockId: null, x: 0, y: 0, width: 200, height: 200, minimized: true, text});
const withPaletteReference = () => {
    const project = initialProject();
    project.targets[1].comments = {note: paletteComment('A plain note'), palette: paletteComment(blockPaletteCommentReference)};
    return project;
};
const assetsOf = () => [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]];

test('opens a format 2 folder with palette comments in full and keeps the settings with a renamed sprite', async t => {
    const disk = folder(withPaletteReference(), assetsOf(), {palette: catGroups});
    const app = editor(initialProject(), new Map(assetsOf()));
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    assert.equal(app.snapshot().targets[1].comments.palette.text, paletteText(catGroups, {isStage: false, name: 'Cat'}));
    assert.equal(app.snapshot().targets[1].comments.note.text, 'A plain note');
    assert.equal(await app.save(), 'No changes to save.');

    const manifest = disk.root.get('sb3-source.json');
    app.edit(targets => {targets[1].name = 'Kitten';});
    disk.log.length = 0;
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write block-palette.json', 'write project.source.json']);
    assert.deepEqual(disk.palette(), {formatVersion: 1, sprites: {Kitten: {groups: ['events', 'control', 'pen']}}});
    assert.equal(disk.project().targets[1].comments.palette.text, blockPaletteCommentReference);
    assert.equal(disk.root.get('sb3-source.json'), manifest);
});

test('a change to palette settings alone writes only block-palette.json', async t => {
    const disk = folder(withPaletteReference(), assetsOf(), {palette: catGroups});
    const app = editor(initialProject(), new Map(assetsOf()));
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    const changed = {formatVersion: 1, sprites: {Cat: {groups: ['motion', 'looks']}}};
    app.edit(targets => {targets[1].comments.palette.text = paletteText(changed, {isStage: false, name: 'Cat'});});
    assert.deepEqual(app.mounted.unsavedPaths(), new Set(['block-palette.json']));
    assert.deepEqual(app.mounted.readUnsavedFile('block-palette.json'), bytes(stringify(changed)));
    disk.log.length = 0;
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write block-palette.json']);
    assert.deepEqual(disk.palette(), changed);
});

test('moves a folder to format 2 when palette settings appear, and back to format 1 when they go', async t => {
    const {disk, app} = await setup(t);
    const stage = {formatVersion: 1, order: ['events', 'control'], stage: {groups: ['events']}};
    app.edit(targets => {
        targets[0].comments = {palette: paletteComment(paletteText(stage, {isStage: true, name: 'Stage'}))};
    });
    disk.log.length = 0;
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write block-palette.json', 'write sb3-source.json', 'write project.source.json']);
    assert.deepEqual(disk.palette(), stage);
    assert.equal(disk.project().targets[0].comments.palette.text, blockPaletteCommentReference);
    assert.deepEqual(Object.keys(disk.manifest()),
        ['formatVersion', 'project', 'note', 'embeddedExtensions', 'assetsDirectory', 'archiveEntries', 'blockPalette']);
    assert.equal(disk.manifest().formatVersion, 2);

    app.edit(targets => {targets[0].comments = {};});
    disk.log.length = 0;
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write sb3-source.json', 'write project.source.json', 'remove block-palette.json']);
    assert.equal(disk.palette(), null);
    assert.equal(disk.manifest().formatVersion, 1);
    assert.equal(disk.manifest().blockPalette, undefined);
});

test('writes block palette settings that the toolchain checks and rebuilds byte for byte', async t => {
    const {disk, app} = await setup(t);
    const document = {formatVersion: 1, order: ['events', 'pen'], stage: {groups: ['events']},
        sprites: {Cat: {groups: ['events', 'pen', 'myExt/geometry']}}};
    app.edit(targets => {
        targets[0].comments = {stagePalette: paletteComment(paletteText(document, {isStage: true, name: 'Stage'}))};
        targets[1].comments = {catPalette: paletteComment(paletteText(document, {isStage: false, name: 'Cat'}))};
    });
    assert.equal(await app.save(), 'Project folder saved.');
    const working = await mkdtemp(join(tmpdir(), 'tw-project-palette-'));
    t.after(() => rm(working, {recursive: true, force: true}));
    const source = join(working, 'source');
    await mkdir(join(source, 'assets'), {recursive: true});
    for (const [prefix, files] of [['', disk.root], ['assets', disk.assetFiles]]) {
        await Promise.all([...files].map(([name, entry]) => writeFile(join(source, prefix, name), entry.data)));
    }
    execFileSync(process.execPath, [cli, 'check', source]);
    const archive = join(working, 'palette.sb3');
    execFileSync(process.execPath, [cli, 'build', source, '--output', archive]);
    // Since 0.26 the toolchain imports palette comments as plain comments in format 1, with the same text.
    const imported = join(working, 'imported');
    execFileSync(process.execPath, [cli, 'import', archive, '--output', imported, '--yes']);
    const importedProject = JSON.parse(await readFile(join(imported, 'project.source.json'), 'utf8'));
    assert.equal(JSON.parse(await readFile(join(imported, 'sb3-source.json'), 'utf8')).formatVersion, 1);
    assert.equal(importedProject.targets[0].comments.stagePalette.text, paletteText(document, {isStage: true, name: 'Stage'}));
    assert.equal(importedProject.targets[1].comments.catPalette.text, paletteText(document, {isStage: false, name: 'Cat'}));
});

test('refuses folders whose format or palette settings do not agree', async t => {
    const cases = [
        ['format 3', folder(initialProject(), assetsOf(), {manifest: {formatVersion: 3}})],
        ['format 2 without palette file', folder(initialProject(), assetsOf(), {manifest: {formatVersion: 2}})],
        ['format 1 naming a palette file', folder(initialProject(), assetsOf(), {manifest: {blockPalette: 'block-palette.json'}})],
        ['reference without settings', folder(withPaletteReference(), assetsOf(), {palette: {formatVersion: 1}})],
        ['settings for an unknown sprite', folder(withPaletteReference(), assetsOf(),
            {palette: {formatVersion: 1, sprites: {Cat: {groups: []}, Dog: {groups: []}}}})]
    ];
    for (const [label, disk] of cases) {
        const app = editor(initialProject(), new Map(assetsOf()));
        t.after(() => app.mounted.dispose());
        await assert.rejects(app.mounted.openDirectory(disk.directory, () => true), {code: 'unsupported'}, label);
    }
});

const stateStorage = files => ({twplusactorstate: {files}});
const start = 'kind: actor-state\nversion: 1\nx: 70\n"y": 80\n';
const pose = 'kind: actor-state\nversion: 1\ncostume: cat\n';

test('opens actor state files as documents in the project, and saves edits back to the files', async t => {
    const project = {...initialProject(), extensions: ['twplusactorstate'],
        extensionStorage: stateStorage('directory:actor-states')};
    const disk = folder(project, [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]],
        {states: [['start.yml', bytes(start)], ['pose.yml', bytes(pose)]]});
    const app = editor(project, new Map());
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    assert.deepEqual(app.snapshot().extensionStorage, stateStorage({'actor-states/pose.yml': pose, 'actor-states/start.yml': start}),
        'the VM gets the texts, in path order');

    // The extension overwrites one document and adds another; the project file keeps its reference.
    const moved = start.replace('x: 70', 'x: -5');
    app.editProject(state => {
        state.extensionStorage = stateStorage({'actor-states/new.yml': pose, 'actor-states/pose.yml': pose,
            'actor-states/start.yml': moved});
    });
    let current;
    t.after(followProjectFolder(app.vm, folder => {current = folder;}));
    assert.deepEqual([...current.unsavedPaths()].sort(), ['actor-states/new.yml', 'actor-states/start.yml']);
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write actor-states/start.yml', 'write actor-states/new.yml']);
    assert.deepEqual(disk.states(), new Map([['start.yml', moved], ['pose.yml', pose], ['new.yml', pose]]));
    assert.deepEqual(disk.project().extensionStorage, stateStorage('directory:actor-states'));

    // A document the project no longer has is removed from the folder.
    disk.log.length = 0;
    app.editProject(state => {delete state.extensionStorage.twplusactorstate.files['actor-states/pose.yml'];});
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['remove actor-states/pose.yml']);
    assert.deepEqual([...disk.states().keys()], ['start.yml', 'new.yml']);
});

test('the first document of a project creates actor-states/ and the reference', async t => {
    const {disk, app} = await setup(t);
    app.editProject(state => {
        state.extensions = ['twplusactorstate'];
        state.extensionStorage = stateStorage({'actor-states/start.yml': start});
    });
    assert.equal(await app.save(), 'Project folder saved.');
    assert.deepEqual(disk.log, ['write actor-states/start.yml', 'write project.source.json']);
    assert.deepEqual(disk.states(), new Map([['start.yml', start]]));
    assert.deepEqual(disk.project().extensionStorage, stateStorage('directory:actor-states'));

    // The folder builds with the toolchain into the same storage the VM had.
    const working = await mkdtemp(join(tmpdir(), 'tw-project-states-'));
    t.after(() => rm(working, {recursive: true, force: true}));
    const source = join(working, 'source');
    await mkdir(join(source, 'assets'), {recursive: true});
    await mkdir(join(source, 'actor-states'), {recursive: true});
    for (const [prefix, files] of [['', disk.root], ['assets', disk.assetFiles]]) {
        await Promise.all([...files].map(([name, entry]) => writeFile(join(source, prefix, name), entry.data)));
    }
    await writeFile(join(source, 'actor-states', 'start.yml'), start);
    const archive = join(working, 'states.sb3');
    execFileSync(process.execPath, [cli, 'build', source, '--output', archive]);
    const imported = join(working, 'imported');
    execFileSync(process.execPath, [cli, 'import', archive, '--output', imported, '--yes']);
    assert.equal(await readFile(join(imported, 'actor-states', 'start.yml'), 'utf8'), start);
});

test('a document edited or added outside the Editor needs a reload, and a broken one is refused', async t => {
    const project = {...initialProject(), extensions: ['twplusactorstate'],
        extensionStorage: stateStorage('directory:actor-states')};
    const disk = folder(project, [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]], {states: [['start.yml', bytes(start)]]});
    const app = editor(project, new Map());
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    disk.setState('start.yml', pose);
    // Saving over a document changed on disk is a conflict, not a silent overwrite.
    app.editProject(state => {state.extensionStorage = stateStorage({'actor-states/start.yml': moved()});});
    assert.match(await app.save(), /^The project folder changed outside the editor/u);
    assert.equal(disk.states().get('start.yml'), pose);

    // A folder whose actor-states/ holds a file the extension cannot name does not open.
    const broken = folder(project, [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]], {states: [['.hidden.yml', bytes(start)]]});
    const other = editor(project, new Map());
    t.after(() => other.mounted.dispose());
    assert.notEqual(await other.mounted.openDirectory(broken.directory, () => true).catch(error => error), 'opened');
});
const moved = () => start.replace('x: 70', 'x: 1');

test('a save the user stopped (AbortError) shows no failure message', async t => {
    const {disk, app} = await setup(t);
    app.edit(targets => {targets[1].costumes.push(reference('cat2', green));});
    disk.aborts.add('project.source.json');
    assert.equal(await app.save(), '');
    disk.aborts.clear();
    assert.equal(await app.save(), 'Project folder saved.');
});

// The origin record `sb3-toolchain` leaves for a published extension.
const originRecord = (id, bundle) => {
    const api = bytes(JSON.stringify({formatVersion: 1, id, blocks: [], menus: []}));
    const sha256 = data => createHash('sha256').update(data).digest('hex');
    const name = `@example/${id}`;
    return lockPublishedExtension({
        distribution: {formatVersion: 1, id, package: name, version: '1.2.3', name: id, description: 'Fixture', license: 'MIT',
            execution: 'sandboxed', resources: {schemaVersion: 1, resources: []},
            bundle: {file: `${id}.js`, size: bundle.length, sha256: sha256(bundle)},
            api: {file: 'extension-manifest.json', size: api.length, sha256: sha256(api)}},
        source: {provider: 'npm', package: name, version: '1.2.3', integrity: `sha512-${'A'.repeat(86)}==`},
        bytes: bundle, apiBytes: api,
        measurements: {downloadBytes: 0, expandedBytes: 0, cacheBytes: 0, temporaryDiskBytes: 0}
    });
};
const initialAssets = [[`${md5(red)}.svg`, red], [`${md5(blue)}.svg`, blue]];
const recordsEntry = 'tw-plus/extension-locks.json';
const recordedArchive = {archiveEntries: ['project.json', ...initialAssets.map(([name]) => name), recordsEntry]};
async function buildsWith(disk, t) {
    const working = await mkdtemp(join(tmpdir(), 'tw-project-records-'));
    t.after(() => rm(working, {recursive: true, force: true}));
    const source = join(working, 'source');
    for (const [prefix, files] of [['', disk.root], ['assets', disk.assetFiles], ['extensions', disk.extensionFiles]]) {
        await mkdir(join(source, prefix), {recursive: true});
        for (const [name, entry] of files) await writeFile(join(source, prefix, name), entry.data);
    }
    const require = createRequire(import.meta.url);
    const cli = join(dirname(require.resolve('@kubohiroya/sb3-toolchain/package.json')), 'dist/bin.js');
    const archive = join(working, 'built.sb3'), imported = join(working, 'imported');
    execFileSync(process.execPath, [cli, 'build', source, '--output', archive]);
    await importSb3({inputPath: archive, outputDirectory: imported});
    return JSON.parse(await readFile(join(imported, 'embedded-extensions.json'), 'utf8'));
}

test('a project whose extension was upgraded to a pinned address opens and saves with its origin record', async t => {
    const artifactLock = originRecord('pinned', extension('pinned'));
    const project = initialProject();
    const script = extension('embedded');
    Object.assign(project, {
        extensions: ['pen', 'pinned', 'embedded'], extensionURLs: {embedded: ref('embedded')},
        turboWarpPlus: {schemaVersion: 1, extensions: [{id: 'pinned', execution: 'sandboxed', sha256: artifactLock.bundleSHA256,
            source: {type: 'remote-cacheable', url: 'https://cdn.jsdelivr.net/npm/@example/pinned@1.2.3/dist/pinned.js'}}]}
    });
    const embedded = {formatVersion: 2, extensions: [{id: 'embedded', path: 'extensions/embedded.js',
        mediaType: 'text/javascript', parameters: [], encoding: 'base64'}],
    referencedExtensions: [{id: 'pinned', artifactLock}]};
    const disk = folder(project, initialAssets, {embedded, scripts: [['embedded.js', script]], manifest: recordedArchive});
    const app = editor(project, new Map(initialAssets));
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    app.edit(targets => {targets[1].x = 12;});
    assert.equal(await app.save(), 'Project folder saved.');
    assert.equal(disk.project().targets[1].x, 12);
    assert.deepEqual(disk.project().turboWarpPlus, project.turboWarpPlus);
    assert.deepEqual(disk.embedded(), embedded);
    assert.deepEqual(await buildsWith(disk, t), embedded);

    // A record for other bytes than the project pins is refused before anything loads.
    const other = originRecord('pinned', extension('pinned', '別'));
    const altered = folder(project, initialAssets, {embedded: {...embedded, referencedExtensions: [{id: 'pinned', artifactLock: other}]},
        scripts: [['embedded.js', script]], manifest: recordedArchive});
    await assert.rejects(app.mounted.openDirectory(altered.directory, () => true), {code: 'unsupported'});
});

test('replacing embedded code drops the origin record of the old code and keeps the others', async t => {
    const scripts = new Map(['first', 'second'].map(id => [`${id}.js`, extension(id)]));
    const project = {...initialProject(), extensions: ['first', 'second'], extensionURLs: {first: ref('first'), second: ref('second')}};
    const entry = id => ({id, path: `extensions/${id}.js`, mediaType: 'text/javascript', parameters: [], encoding: 'base64',
        artifactLock: originRecord(id, scripts.get(`${id}.js`))});
    const embedded = {formatVersion: 2, extensions: [entry('first'), entry('second')]};
    const disk = folder(project, initialAssets, {embedded, scripts: [...scripts], manifest: recordedArchive});
    const app = editor(project, new Map(initialAssets));
    t.after(() => app.mounted.dispose());
    assert.equal(await app.mounted.openDirectory(disk.directory, () => true), 'opened');
    const replace = id => app.editProject(edited => {
        edited.extensionURLs[id] = `data:text/javascript;base64,${Buffer.from(extension(id, '変更済み')).toString('base64')}`;
    });
    replace('first');
    assert.equal(await app.save(), 'Project folder saved.');
    assert.equal(disk.embedded().extensions[0].artifactLock, undefined);
    assert.deepEqual(disk.embedded().extensions[1], embedded.extensions[1]);
    assert.ok(disk.manifest().archiveEntries.includes(recordsEntry));
    assert.deepEqual(await buildsWith(disk, t), disk.embedded());

    // Without any record left, the folder no longer lists them, or the toolchain would refuse to build it.
    replace('second');
    assert.equal(await app.save(), 'Project folder saved.');
    assert.equal(disk.manifest().archiveEntries.includes(recordsEntry), false);
    assert.deepEqual((await buildsWith(disk, t)).extensions.map(({artifactLock}) => artifactLock), [undefined, undefined]);
    assert.equal(await app.save(), 'No changes to save.');
});

test('a stage switch during the final write invalidates the save plan before close', async t => {
    const {disk, app} = await setup(t);
    app.edit(targets => {targets[1].name = 'Kitten';});
    const get = disk.directory.getFileHandle;
    disk.directory.getFileHandle = async (name, options) => {
        const handle = await get(name, options);
        if (name === 'project.source.json') {
            const open = handle.createWritable;
            handle.createWritable = async options => {
                const writer = await open(options);
                const write = writer.write;
                writer.write = async data => {
                    await write(data);
                    app.vm.runtime.getTargetForStage = () => ({});
                };
                return writer;
            };
        }
        return handle;
    };
    assert.match(await app.save(), /^The project folder changed outside the editor/u);
    assert.equal(disk.project().targets[1].name, 'Cat');
    assert.deepEqual(disk.log, []);
});
