import assert from 'node:assert/strict';
import {test} from 'node:test';
import {keepProjectFolder, mountProjectFolder, noteSharedProjectSave, projectFolderActions} from '../dist/index.js';

const stringify = value => `${JSON.stringify(value, null, 2)}\n`;
const clone = value => JSON.parse(JSON.stringify(value));
const project = {targets: [{isStage: true, name: 'Stage', tempo: 60, volume: 100, blocks: {}}]};

/** One folder on the device, which several tabs can have open. */
function disk() {
    let clock = 1_000;
    const files = new Map();
    const write = (name, data) => files.set(name, {data, lastModified: clock++});
    write('project.source.json', stringify(project));
    write('embedded-extensions.json', stringify({formatVersion: 1, extensions: []}));
    write('sb3-source.json', stringify({formatVersion: 1, project: 'project.source.json',
        embeddedExtensions: 'embedded-extensions.json', assetsDirectory: 'assets', archiveEntries: ['project.json']}));
    const directory = {
        name: 'Folder',
        async getFileHandle(name) {
            if (!files.has(name)) throw new DOMException('missing', 'NotFoundError');
            return {
                async getFile() {
                    const {data, lastModified} = files.get(name);
                    return new File([data], name, {lastModified});
                },
                async createWritable() {
                    let pending;
                    return {async write(data) {pending = data.slice();}, async close() {write(name, pending);}, async abort() {}};
                }
            };
        },
        async getDirectoryHandle() {return {getFileHandle: async () => {throw new DOMException('missing', 'NotFoundError');}, values: () => []};}
    };
    const read = async () => JSON.parse(await (await (await directory.getFileHandle('project.source.json')).getFile()).text());
    return {directory, read, writeProject: value => write('project.source.json', stringify(value))};
}

/** A tab with its own VM, which makes a new stage and tells its listeners on every load, as the real one does. */
function tab() {
    let state;
    let stage = {};
    const listeners = new Map();
    const prepared = [];
    const vm = {
        runtime: {
            storage: {addHelper() {}},
            get targets() {return state.targets.map(target => ({id: `${target.name}-id`, isStage: true, isOriginal: true, getName: () => target.name}));},
            getTargetForStage: () => stage,
            on(name, listener) {listeners.set(name, listener);},
            off() {}
        },
        on() {}, off() {}, quit() {},
        async loadProject(text) {
            state = JSON.parse(text);
            stage = {};
            listeners.get('PROJECT_LOADED')?.();
        },
        toJSON: () => JSON.stringify(state)
    };
    const view = {showDirectoryPicker: () => assert.fail('Unexpected picker call'), clearTimeout, setTimeout};
    const document = {defaultView: view, createElement: () => ({style: {}, dataset: {}, setAttribute() {}, remove() {}}), body: {append() {}}};
    const asked = [];
    const host = {confirm: question => {asked.push(question.title); return host.answer;}, answer: false, isProjectDirty: () => false, beforeLoad() {}, onOpened() {}, onSaved() {}, screenState: {
        serialize: () => undefined, prepareLoad: text => prepared.push(text)
    }};
    const folder = mountProjectFolder({vm, document, host});
    return {vm, folder, host, asked, prepared, edit(change) {Object.assign(state.targets[0], change);},
        open: async target => assert.equal(await folder.openDirectory(target.directory, () => true), 'opened')};
}
const withStage = change => {
    const value = clone(project);
    Object.assign(value.targets[0], change);
    return value;
};

test('keeps the folder open while the same project is loaded again, and saves the edits it came with', async () => {
    const folder = disk();
    const second = tab();
    await second.open(folder);
    const opened = second.folder.directory;
    // Another tab has an unsaved edit, which arrives with the shared copy.
    const loads = second.prepared.length;
    assert.equal(await keepProjectFolder(second.vm, async () => {
        await second.vm.loadProject(JSON.stringify(withStage({tempo: 90})));
        return 'loaded';
    }), 'loaded');
    assert.equal(second.folder.directory, opened);
    assert.equal(second.prepared.length, loads + 1, 'the layout is kept for the load');
    assert.ok(projectFolderActions(second.vm).save, 'Save still writes to the folder');
    // The copy may also be older than the folder, so the first save asks, and writes nothing without a yes.
    await assert.rejects(second.folder.save(), {name: 'AbortError'});
    assert.deepEqual(await folder.read(), project);
    second.host.answer = true;
    assert.equal((await second.folder.save()).status, 'saved');
    assert.equal(second.asked.length, 2);
    assert.equal((await folder.read()).targets[0].tempo, 90);
    assert.equal((await second.folder.save()).status, 'unchanged');
});

test('closes the folder when that load fails or another project is loaded', async () => {
    const folder = disk();
    const second = tab();
    await second.open(folder);
    await assert.rejects(keepProjectFolder(second.vm, async () => {throw new Error('broken');}), /broken/);
    assert.equal(second.folder.directory, null);
    await second.open(folder);
    await second.vm.loadProject(JSON.stringify(project));
    assert.equal(second.folder.directory, null);
    // Without an open folder the load just runs.
    assert.equal(await keepProjectFolder(second.vm, async () => 'plain'), 'plain');
    assert.equal(await keepProjectFolder({}, async () => 'unknown'), 'unknown');
});

test('saves from one tab after another sharing tab saved', async () => {
    const folder = disk();
    const first = tab();
    const second = tab();
    await first.open(folder);
    await second.open(folder);
    for (const {edit} of [first, second]) edit({tempo: 90});
    assert.equal((await first.folder.save()).status, 'saved');
    noteSharedProjectSave(second.vm);
    // An edit made after the other tab's save is still this tab's to save.
    second.edit({volume: 50});
    assert.equal((await second.folder.save()).status, 'saved');
    assert.deepEqual(await folder.read(), withStage({tempo: 90, volume: 50}));
    first.edit({volume: 50});
    noteSharedProjectSave(first.vm);
    assert.equal((await first.folder.save()).status, 'unchanged');
});

test('refuses to save over a change that is not the other tab\'s save', async () => {
    const folder = disk();
    const second = tab();
    await second.open(folder);
    second.edit({tempo: 90});
    noteSharedProjectSave(second.vm);
    folder.writeProject(withStage({tempo: 120}));
    second.edit({volume: 50});
    await assert.rejects(second.folder.save(), /conflict/);
    assert.deepEqual(await folder.read(), withStage({tempo: 120}));
});

test('saves without asking when the shared copy is what the folder holds, or once the other tab saved it', async () => {
    const folder = disk();
    const first = tab();
    const second = tab();
    await first.open(folder);
    await second.open(folder);
    await keepProjectFolder(second.vm, () => second.vm.loadProject(JSON.stringify(project)));
    second.edit({volume: 50});
    assert.equal((await second.folder.save()).status, 'saved');

    const third = tab();
    await third.open(folder);
    const shared = withStage({volume: 50, tempo: 90});
    await keepProjectFolder(third.vm, () => third.vm.loadProject(JSON.stringify(shared)));
    second.edit({tempo: 90});
    assert.equal((await second.folder.save()).status, 'saved');
    noteSharedProjectSave(third.vm);
    assert.equal((await third.folder.save()).status, 'unchanged');
    assert.deepEqual([...second.asked, ...third.asked], []);
    assert.deepEqual(await folder.read(), shared);
});
