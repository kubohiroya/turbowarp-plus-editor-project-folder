import {assetKey, assetTypeFor, equal, isObject, manifestFile, projectFile, sameBytes, unsupported} from './source.js';
import type {Asset, FolderSource, Json, JsonObject, Project, Storage} from './source.js';
import type {ReloadTarget} from './block-reload.js';

type AssetList = 'costumes' | 'sounds';
type Reference = JsonObject & {name: string; assetId: string; dataFormat: string; md5ext: string};
type AssetEdit = {
    kind: AssetList;
    index: number;
    stage: boolean;
    target: string;
    before: Reference;
    after: Reference;
    oldAsset: Asset;
    newAsset: Asset;
};

type RuntimeAsset = {
    name: string; md5: string; assetId: string; dataFormat: string; asset?: Asset | null;
    skinId?: number | null; rotationCenterX?: number; rotationCenterY?: number; bitmapResolution?: number;
    soundId?: string; broken?: unknown; sampleCount?: number; rate?: number; format?: string; data?: null;
};
type SoundPlayer = {id: string; dispose(): void};
type SoundBank = {addSoundPlayer(player: SoundPlayer): void; removeSoundPlayer(id: string): void};
type AssetSprite = {costumes: RuntimeAsset[]; sounds: RuntimeAsset[]; soundBank?: SoundBank | null};
type AssetTarget = ReloadTarget & {id?: string; sprite?: AssetSprite; currentCostume: number; setCostume(index: number): void};
type AssetRuntime = {storage: Storage; targets?: readonly ReloadTarget[]; renderer?: {destroySkin(id: number): void} | null};

/** The VM's import functions. They receive a validated asset and prepare it off the live sprite lists. */
export type AssetReloadLoaders = {
    loadCostume(md5ext: string, costume: RuntimeAsset, runtime: AssetRuntime): Promise<RuntimeAsset>;
    loadSound(sound: RuntimeAsset, runtime: AssetRuntime, bank: Pick<SoundBank, 'addSoundPlayer'>): Promise<RuntimeAsset>;
};

const reject = () => unsupported('Only validated replacements in existing costume or sound slots can be reloaded');
const assetSound = (value: RuntimeAsset) => value.soundId;
const skin = (value: RuntimeAsset) => value.skinId;
const sameFiles = (left: Map<string, Uint8Array>, right: Map<string, Uint8Array>) =>
    left.size === right.size && [...left].every(([name, bytes]) => {
        const other = right.get(name);
        return other !== undefined && sameBytes(bytes, other);
    });

export const sameFolderContents = (left: FolderSource, right: FolderSource) =>
    sameFiles(left.files, right.files) && sameFiles(left.bytes, right.bytes) && sameFiles(left.extensionBytes, right.extensionBytes) &&
    sameFiles(left.stateBytes, right.stateBytes);

export const changedAssetLists = (before: Project, after: Project) =>
    before.targets.some((target, index) => !equal(target.costumes, after.targets[index]?.costumes) ||
        !equal(target.sounds, after.targets[index]?.sounds));

const reference = (entry: Json): Reference => {
    if (!isObject(entry) || typeof entry.name !== 'string' || typeof entry.assetId !== 'string' ||
        typeof entry.dataFormat !== 'string' || typeof entry.md5ext !== 'string') return reject();
    return entry as Reference;
};
const list = (value: Json | undefined) => Array.isArray(value) ? value.map(reference) : reject();
const fields = {
    costumes: new Set(['assetId', 'dataFormat', 'md5ext', 'bitmapResolution', 'rotationCenterX', 'rotationCenterY']),
    sounds: new Set(['assetId', 'dataFormat', 'md5ext', 'format', 'rate', 'sampleCount'])
};
const fixedFields = (entry: Reference, kind: AssetList) =>
    Object.fromEntries(Object.entries(entry).filter(([key]) => !fields[kind].has(key)));

const folderManifest = (source: FolderSource) => {
    const {archiveEntries, ...value} = JSON.parse(new TextDecoder().decode(source.files.get(manifestFile))) as JsonObject;
    const nonAssets = (archiveEntries as string[]).filter(name => !source.bytes.has(name));
    return {...value, archiveEntries: nonAssets};
};

/** Both sources have already passed readFolder, including archive membership and hashes. */
export function planAssetReload(before: FolderSource, after: FolderSource, storage: Storage): AssetEdit[] {
    const {targets: oldTargets, ...oldProject} = before.project;
    const {targets: newTargets, ...newProject} = after.project;
    if (oldTargets.length !== newTargets.length || !equal(oldProject, newProject) ||
        !equal(folderManifest(before), folderManifest(after)) || !sameFiles(before.extensionBytes, after.extensionBytes) ||
        !sameFiles(new Map([...before.files].filter(([name]) => name !== projectFile && name !== manifestFile)),
            new Map([...after.files].filter(([name]) => name !== projectFile && name !== manifestFile)))) return reject();
    // An existing content-addressed file must keep its bytes even when a different slot is replaced.
    for (const [name, bytes] of before.bytes) {
        const next = after.bytes.get(name);
        if (next && !sameBytes(bytes, next)) return reject();
    }
    const getAsset = (source: FolderSource, kind: AssetList, entry: Reference) =>
        source.storageAssets.get(assetKey(assetTypeFor(storage, kind, entry.dataFormat), entry.assetId, entry.dataFormat)) ?? reject();
    const edits: AssetEdit[] = [];
    for (const [targetIndex, oldTarget] of oldTargets.entries()) {
        const {costumes: _a, sounds: _b, ...oldRest} = oldTarget;
        const {costumes: _c, sounds: _d, ...newRest} = newTargets[targetIndex];
        if (!equal(oldRest, newRest)) return reject();
        for (const kind of ['costumes', 'sounds'] as const) {
            const oldList = oldTarget[kind];
            const newList = newTargets[targetIndex][kind];
            if (equal(oldList, newList)) continue;
            const from = list(oldList);
            const to = list(newList);
            if (from.length !== to.length || new Set(from.map(entry => entry.name)).size !== from.length) return reject();
            for (const [index, previous] of from.entries()) {
                const next = to[index];
                if (equal(previous, next)) continue;
                if (previous.md5ext === next.md5ext || !equal(fixedFields(previous, kind), fixedFields(next, kind))) return reject();
                edits.push({kind, index, stage: oldTarget.isStage, target: oldTarget.name,
                    before: previous, after: next, oldAsset: {assetId: previous.assetId, dataFormat: previous.dataFormat,
                        data: before.bytes.get(previous.md5ext) ?? reject()}, newAsset: getAsset(after, kind, next)});
            }
        }
    }
    return edits.length ? edits : reject();
}

const matches = (value: RuntimeAsset, reference: Reference, asset: Asset) =>
    value != null && !value.broken && value.name === reference.name && value.md5 === reference.md5ext &&
    value.assetId === reference.assetId && value.dataFormat === reference.dataFormat &&
    value.asset?.assetId === asset.assetId && value.asset.dataFormat === asset.dataFormat && sameBytes(value.asset.data, asset.data);

const readNumber = (value: Json | undefined) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const importRecord = (edit: AssetEdit): RuntimeAsset => {
    const {name, md5ext: md5, assetId, dataFormat} = edit.after;
    const base = {name, md5, assetId, dataFormat, asset: edit.newAsset};
    if (edit.kind === 'costumes') {
        const {bitmapResolution, rotationCenterX, rotationCenterY} = edit.after;
        return {...base, bitmapResolution: readNumber(bitmapResolution), rotationCenterX: readNumber(rotationCenterX),
            rotationCenterY: readNumber(rotationCenterY), skinId: null};
    }
    const {format, rate, sampleCount} = edit.after;
    return {...base, format: typeof format === 'string' ? format : undefined,
        rate: readNumber(rate), sampleCount: readNumber(sampleCount), data: null};
};

const assetMetadata = {
    costumes: ['bitmapResolution', 'rotationCenterX', 'rotationCenterY'],
    sounds: ['format', 'rate', 'sampleCount']
} as const;

export async function applyAssetReload<T>(runtime: AssetRuntime, loaders: AssetReloadLoaders, edits: AssetEdit[],
    baseline: Project, ids: readonly string[] | undefined, checkFresh: () => Promise<boolean>, refreshTargets: () => void,
    finish: (targets: readonly ReloadTarget[]) => T) {
    const {renderer} = runtime;
    const runtimeTargets = () => (runtime.targets ?? []) as readonly AssetTarget[];
    const matchesTarget = (edit: AssetEdit, target: {isStage: boolean}, name: () => string) =>
        target.isStage === edit.stage && (edit.stage || name() === edit.target);
    const resolve = (edit: AssetEdit) => {
        const matching = runtimeTargets().filter(target => target.isOriginal && matchesTarget(edit, target, () => target.getName()));
        const index = baseline.targets.findIndex(target => matchesTarget(edit, target, () => target.name));
        const target = matching[0];
        const expectedId = ids?.[index];
        if (matching.length !== 1 || index < 0 || (expectedId !== undefined && expectedId !== target.id) || !target.sprite) return reject();
        const entries = target.sprite[edit.kind];
        const old = entries[edit.index];
        const saved = baseline.targets[index][edit.kind];
        if (!Array.isArray(saved) || entries.length !== saved.length) return reject();
        const previous = saved[edit.index];
        if (!matches(old, edit.before, edit.oldAsset) || !isObject(previous) ||
            !assetMetadata[edit.kind].every(key => equal(old[key], previous[key]))) return reject();
        return {edit, target, entries, old, bank: target.sprite.soundBank};
    };
    const originals = edits.map(resolve);
    const allEntries = (kind: AssetList) => runtimeTargets().flatMap(target => target.sprite?.[kind] ?? []);
    const oldSkins = new Set(allEntries('costumes').map(skin));
    const newSkins = new Set<number>();
    const newPlayers = new Set<SoundPlayer>();
    const registeredPlayers = new Map<SoundPlayer, SoundBank>();
    const applied: typeof originals = [];
    const drawables = new Map<AssetTarget, number>();
    let committed = false;
    const restore = (action: () => void) => {
        // Cleanup must continue after an individual renderer or audio failure.
        try { action(); } catch {}
    };
    try {
        // Loader failures and incomplete source writes must not leave a partially changed sprite.
        const prepared: (typeof originals[number] & {replacement: RuntimeAsset; player?: SoundPlayer})[] = [];
        for (const original of originals) {
            const {edit, bank, old} = original;
            const input = importRecord(edit);
            let replacement: RuntimeAsset = input;
            let player: SoundPlayer | undefined;
            if (edit.kind === 'costumes') {
                if (!renderer || typeof old.skinId !== 'number') return reject();
                try {
                    replacement = await loaders.loadCostume(edit.after.md5ext, input, runtime);
                } finally {
                    for (const id of [input.skinId, replacement?.skinId]) {
                        if (typeof id === 'number' && !oldSkins.has(id)) newSkins.add(id);
                    }
                }
                const id = replacement?.skinId;
                if (typeof id !== 'number' || !newSkins.has(id) || prepared.some(entry => entry.replacement.skinId === id)) return reject();
            } else {
                if (!bank || typeof bank.removeSoundPlayer !== 'function' || !old.soundId) return reject();
                replacement = await loaders.loadSound(input, runtime, {addSoundPlayer(value) {
                    newPlayers.add(value);
                    player = value;
                }});
                // Scratch Audio falls back to a one-sample placeholder when decoding fails.
                const id = player?.id;
                if (!id || replacement?.soundId !== id || (replacement.sampleCount ?? 0) <= 1 ||
                    allEntries('sounds').some(entry => entry.soundId === id) ||
                    prepared.some(entry => entry.player?.id === id)) return reject();
            }
            if (!matches(replacement, edit.after, edit.newAsset)) return reject();
            prepared.push({...original, replacement, player});
        }
        if (!await checkFresh() || runtime.renderer !== renderer) return null;
        for (const original of originals) {
            const latest = resolve(original.edit);
            if (latest.target !== original.target || latest.entries !== original.entries ||
                latest.old !== original.old || latest.bank !== original.bank) return reject();
        }
        for (const item of prepared) {
            const {edit, target, entries, replacement, player, bank} = item;
            if (player && bank) {
                registeredPlayers.set(player, bank);
                bank.addSoundPlayer(player);
            }
            applied.push(item);
            entries[edit.index] = replacement;
            if (edit.kind === 'costumes') {
                for (const drawable of runtimeTargets()) {
                    if (drawable.sprite === target.sprite && drawable.currentCostume === edit.index) {
                        drawables.set(drawable, drawable.currentCostume);
                    }
                }
            }
        }
        for (const [target, index] of drawables) target.setCostume(index);
        refreshTargets();
        const result = finish([...new Set(originals.map(item => item.target))]);
        committed = true;
        return {result};
    } finally {
        // The sprite slots are restored before refreshing any drawable that may already point at a new skin.
        if (!committed) {
            for (const item of applied.reverse()) restore(() => {item.entries[item.edit.index] = item.old;});
            for (const [target, index] of drawables) restore(() => target.setCostume(index));
            if (applied.length) restore(refreshTargets);
            for (const player of newPlayers) {
                const bank = registeredPlayers.get(player);
                restore(() => {
                    if (bank) bank.removeSoundPlayer(player.id);
                    else player.dispose();
                });
            }
            for (const id of newSkins) restore(() => renderer?.destroySkin(id));
        } else {
            const retainedSkins = new Set(allEntries('costumes').map(skin));
            const retainedSounds = new Set(allEntries('sounds').map(assetSound));
            for (const id of newSkins) if (!retainedSkins.has(id)) restore(() => renderer?.destroySkin(id));
            for (const player of newPlayers) if (!registeredPlayers.has(player)) restore(() => player.dispose());
            for (const {old: {skinId, soundId}, bank, edit} of originals) {
                if (edit.kind === 'costumes' && typeof skinId === 'number' && !retainedSkins.has(skinId)) {
                    restore(() => renderer?.destroySkin(skinId));
                    retainedSkins.add(skinId);
                }
                if (edit.kind === 'sounds' && soundId && !retainedSounds.has(soundId)) {
                    restore(() => bank?.removeSoundPlayer(soundId));
                    retainedSounds.add(soundId);
                }
            }
        }
    }
}
