import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {mountProjectFolder} from '../dist/index.js';

const md5 = data => createHash('md5').update(data).digest('hex');
const encode = text => new TextEncoder().encode(text);
const red = encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="red"/></svg>');
const blue = encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="blue"/></svg>');
const green = encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="green"/></svg>');
const tone = encode('sample data for the original sound');
const beep = encode('sample data for the new sound');
const md5ext = (data, format) => `${md5(data)}.${format}`;
const reference = (name, data, dataFormat) => ({name, assetId: md5(data), md5ext: md5ext(data, dataFormat), dataFormat});
const project = (costume, sound = tone) => ({targets: [
    {isStage: true, name: 'Stage', blocks: {}, costumes: [], sounds: []},
    {isStage: false, name: 'Cat', blocks: {}, costumes: [
        {...reference('art', costume, 'svg'), bitmapResolution: 1, rotationCenterX: 0, rotationCenterY: 0}
    ], sounds: [{...reference('voice', sound, 'wav'), format: '', rate: 22050, sampleCount: 40}]}
]});
const serializeAsset = ({name, assetId, md5: ext, dataFormat, rotationCenterX, rotationCenterY, bitmapResolution,
    format, rate, sampleCount}) => ({name, assetId, md5ext: ext, dataFormat, rotationCenterX, rotationCenterY, bitmapResolution,
    format, rate, sampleCount});
const flush = async () => {
    for (let index = 0; index < 30; index++) await new Promise(resolve => setImmediate(resolve));
};

function setup() {
    const files = new Map();
    let clock = 1000;
    const write = (name, data) => files.set(name, {data, stamp: clock++});
    const writeProject = value => write('project.source.json', JSON.stringify(value));
    const replace = (costume, sound = tone, customize = value => value) => {
        const costumeName = md5ext(costume, 'svg');
        const soundName = md5ext(sound, 'wav');
        for (const path of files.keys()) if (path.startsWith('assets/')) files.delete(path);
        write(`assets/${costumeName}`, costume);
        write(`assets/${soundName}`, sound);
        writeProject(customize(project(costume, sound)));
        write('sb3-source.json', JSON.stringify({formatVersion: 1, project: 'project.source.json', assetsDirectory: 'assets',
            embeddedExtensions: 'embedded-extensions.json', archiveEntries: ['project.json', costumeName, soundName]}));
    };
    write('embedded-extensions.json', JSON.stringify({formatVersion: 1, extensions: []}));
    replace(red);
    const directory = (prefix = '') => ({
        name: prefix || 'Project',
        async getDirectoryHandle(name) {return directory(`${prefix}${name}/`);},
        async getFileHandle(name, options) {
            assert.equal(options?.create, undefined, 'external updates only read the project folder');
            return {async getFile() {
                const entry = files.get(prefix + name);
                if (!entry) throw new DOMException('Missing', 'NotFoundError');
                return new File([entry.data], name, {lastModified: entry.stamp});
            }};
        },
        values: () => [...files.keys()].filter(name => name.startsWith(prefix))
            .map(name => ({kind: 'file', name: name.slice(prefix.length)}))
    });

    const state = {dirty: false, running: false, loads: 0, applications: 0, loadDelay: null, failApply: false, emitted: []};
    const AssetType = {Sound: {name: 'Sound'}, ImageVector: {name: 'ImageVector'}, ImageBitmap: {name: 'ImageBitmap'}};
    const assets = new Map();
    const storage = {AssetType, createAsset: (_type, dataFormat, data) => ({assetId: md5(data), dataFormat, data}),
        addHelper(helper) {assets.set('helper', helper);}};
    const skins = new Set();
    let nextSkin = 0, nextSound = 0, nextTarget = 0;
    const destroySkin = id => {skins.delete(id);};
    let source;
    const runtime = {targets: [], getTargetForStage() {return this.targets[0];}, storage, renderer: {destroySkin}, on() {}, off() {}};
    const loadCostume = async (_md5ext, costume) => {
        if (state.loadDelay) await state.loadDelay();
        costume.skinId = nextSkin++;
        skins.add(costume.skinId);
        return costume;
    };
    const loadSound = async (sound, _, bank) => {
        const id = `sound-${nextSound++}`;
        bank.addSoundPlayer({id, dispose() {}});
        return Object.assign(sound, {soundId: id});
    };
    const bank = () => ({
        players: new Map(),
        addSoundPlayer(player) {this.players.set(player.id, player);},
        removeSoundPlayer(id) {
            this.players.get(id)?.dispose();
            this.players.delete(id);
        }
    });
    const vm = {
        runtime, on() {}, off() {}, quit() {},
        emitTargetsUpdate(dirty) {
            assert.equal(dirty, false);
            state.emitted.push(runtime.targets[1].sprite.costumes[0].assetId);
        },
        async loadProject(text) {
            state.loads++;
            source = JSON.parse(text);
            runtime.targets = await Promise.all(source.targets.map(async target => {
                const soundBank = bank();
                const readAsset = async (entry, type) =>
                    ({...entry, md5: entry.md5ext, asset: await assets.get('helper').load(type, entry.assetId, entry.dataFormat)});
                const costumes = await Promise.all(target.costumes.map(async entry =>
                    loadCostume(entry.md5ext, await readAsset(entry, AssetType.ImageVector))));
                const sounds = await Promise.all(target.sounds.map(async entry =>
                    loadSound(await readAsset(entry, AssetType.Sound), runtime, soundBank)));
                return {id: `target-${nextTarget++}`, isOriginal: true, isStage: target.isStage, getName: () => target.name,
                    sprite: {costumes, sounds, soundBank}, currentCostume: 0, visibleSkin: costumes[0]?.skinId,
                    setCostume(index) {this.currentCostume = index; this.visibleSkin = this.sprite.costumes[index].skinId;}};
            }));
        },
        toJSON() {
            return JSON.stringify({...source, targets: source.targets.map((target, index) => ({...target,
                costumes: runtime.targets[index].sprite.costumes.map(serializeAsset),
                sounds: runtime.targets[index].sprite.sounds.map(serializeAsset)}))});
        }
    };
    const elements = [];
    const document = {
        visibilityState: 'visible',
        defaultView: {showDirectoryPicker: () => assert.fail('Unexpected picker call'), setTimeout() {}, clearTimeout() {},
            setInterval() {}, clearInterval() {}, addEventListener() {},
            removeEventListener() {}},
        body: {append() {}}, addEventListener() {}, removeEventListener() {},
        createElement(tag) {
            const listeners = new Map();
            const element = {tag, style: {}, dataset: {}, children: [], isConnected: true, setAttribute() {}, remove() {},
                append(...nodes) {this.children.push(...nodes);}, addEventListener(type, callback) {listeners.set(type, callback);},
                click() {listeners.get('click')?.();}};
            elements.push(element);
            return element;
        }
    };
    const mounted = mountProjectFolder({vm, document, autoReload: false, host: {
        isProjectDirty: () => state.dirty, beforeLoad() {}, onOpened() {}, onSaved() {}, confirm: () => false,
        blockReload: {isRunning: () => state.running, subscribe: () => () => {}, assetLoaders: {loadCostume, loadSound},
            onApplied() {
                if (state.failApply) throw new Error('Host refresh failed');
                state.applications++;
            }}
    }});
    const [notice, button] = elements.find(element => element.tag === 'aside').children;
    return {directory: directory(), state, runtime, skins, mounted, notice, button, replace, write, writeProject};
}

test('replaces validated costumes and sounds in place, updating clone skins and the save baseline', async t => {
    const {directory, state, runtime, skins, mounted, button, replace} = setup();
    t.after(() => mounted.dispose());
    assert.equal(await mounted.openDirectory(directory, () => true), 'opened');
    const cat = runtime.targets[1];
    const clone = {...cat, isOriginal: false};
    runtime.targets.push(clone);
    const originalSkin = cat.visibleSkin;
    const originalSound = cat.sprite.sounds[0].soundId;
    replace(blue, beep);
    assert.equal(await mounted.checkForExternalChanges(), 'changed');
    assert.equal(button.textContent, 'Reload from Disk');
    button.click();
    await flush();

    assert.equal(state.loads, 1);
    assert.equal(state.applications, 1);
    assert.equal(runtime.targets[1], cat);
    assert.equal(cat.visibleSkin, cat.sprite.costumes[0].skinId);
    assert.equal(clone.visibleSkin, cat.visibleSkin);
    assert.deepEqual([...skins], [cat.visibleSkin]);
    assert.equal(skins.has(originalSkin), false);
    assert.equal(cat.sprite.soundBank.players.has(originalSound), false);
    assert.deepEqual([...cat.sprite.soundBank.players.keys()], [cat.sprite.sounds[0].soundId]);
    assert.equal(cat.sprite.sounds[0].assetId, md5(beep));
    assert.deepEqual(state.emitted, [md5(blue)]);
    assert.equal(await mounted.checkForExternalChanges(), 'unchanged');
    assert.equal((await mounted.save()).status, 'unchanged');
});

test('waits for consistent asset bytes and references and offers validated whole reload outside the slot scope', async t => {
    const {directory, state, runtime, mounted, notice, button, replace, write, writeProject} = setup();
    t.after(() => mounted.dispose());
    assert.equal(await mounted.openDirectory(directory, () => true), 'opened');
    writeProject(project(blue));
    assert.equal(await mounted.checkForExternalChanges(), 'changed');
    assert.match(notice.textContent, /asset files and project references/);
    assert.equal(button.hidden, true);
    assert.equal(runtime.targets[1].sprite.costumes[0].assetId, md5(red));

    replace(blue, tone, value => {
        value.targets[1].costumes[0].name = 'renamed';
        return value;
    });
    write(`assets/${md5ext(blue, 'svg')}`, green);
    await mounted.checkForExternalChanges();
    assert.equal(button.textContent, 'Reload Whole Project');
    button.click();
    await flush();
    assert.equal(state.loads, 1, 'a hash mismatch never reaches the VM');

    replace(blue, tone, value => {
        value.targets[1].costumes[0].name = 'renamed';
        return value;
    });
    await mounted.checkForExternalChanges();
    assert.match(notice.textContent, /same costume and sound slots/);
    assert.equal(button.textContent, 'Reload Whole Project');
    button.click();
    await flush();
    assert.equal(state.loads, 2);
    assert.equal(runtime.targets[1].sprite.costumes[0].name, 'renamed');
});

test('restores the previous costume, drawable and sound when host refresh fails during commit', async t => {
    const {directory, state, runtime, skins, mounted, notice, button, replace} = setup();
    t.after(() => mounted.dispose());
    assert.equal(await mounted.openDirectory(directory, () => true), 'opened');
    const cat = runtime.targets[1];
    const oldCostume = cat.sprite.costumes[0];
    const oldSound = cat.sprite.sounds[0];
    state.failApply = true;
    replace(blue, beep);
    await mounted.checkForExternalChanges();
    button.click();
    await flush();

    assert.equal(cat.sprite.costumes[0], oldCostume);
    assert.equal(cat.sprite.sounds[0], oldSound);
    assert.equal(cat.visibleSkin, oldCostume.skinId);
    assert.deepEqual([...skins], [oldCostume.skinId]);
    assert.deepEqual([...cat.sprite.soundBank.players.keys()], [oldSound.soundId]);
    assert.deepEqual(state.emitted, [md5(blue), md5(red)]);
    assert.match(notice.textContent, /could not prepare the replacement assets/);
    assert.equal(button.textContent, 'Reload Whole Project');
});

for (const change of ['disk', 'target', 'dirty', 'running']) {
    test(`does not publish prepared assets if the ${change} changes during decode`, async t => {
        const {directory, state, runtime, skins, mounted, button, replace} = setup();
        t.after(() => mounted.dispose());
        assert.equal(await mounted.openDirectory(directory, () => true), 'opened');
        const cat = runtime.targets[1];
        const old = cat.sprite.costumes[0];
        replace(blue);
        await mounted.checkForExternalChanges();
        state.loadDelay = () => {
            state.loadDelay = null;
            if (change === 'disk') replace(green);
            if (change === 'target') runtime.targets[1] = {...cat, id: 'replacement'};
            if (change === 'dirty') state.dirty = true;
            if (change === 'running') state.running = true;
        };
        button.click();
        await flush();
        assert.equal(runtime.targets[1].sprite.costumes[0], old);
        assert.equal(cat.visibleSkin, old.skinId);
        assert.deepEqual([...skins], [old.skinId]);
        assert.equal(state.applications, 0);
        assert.deepEqual(state.emitted, []);
    });
}
