import {assetKey, assetTypeFor, assertFolderUnchanged, collapsePalette, collapseStates, encodePalette, expandPalette, expandStates,
    extensionLocksEntry, extensionsFile, fileVersion, hasOriginRecords, stateDirectory,
    equal, FolderError, manifestFile, paletteFile, parseProject, planExtensionSave, projectAssets, projectChanges, projectFile, isProjectFolder,
    readFolder, readFolderUpdate, sameBytes, unsupported} from './source.js';
import type {Asset, AssetKind, FolderSource, FolderUpdate, JsonObject, Project, Storage} from './source.js';
import {applyBlockReload, planBlockReload} from './block-reload.js';
import type {ReloadTarget} from './block-reload.js';
import {applyScriptReload, planScriptReload} from './script-reload.js';
import type {DeserializeBlocks, ScriptReloadTarget} from './script-reload.js';
import {applyAssetReload, changedAssetLists, planAssetReload, sameFolderContents} from './asset-reload.js';
import type {AssetReloadLoaders} from './asset-reload.js';
import {createProjectFolder} from './create-folder.js';
import {editorDirectory, parseExplorerState, readExplorerState, screenStateFile, writeExplorerState} from './explorer-state.js';
import type {ExplorerTreeState} from './explorer-state.js';

/**
 * The Editor's screen state, such as `installProjectScreenState` of the workbench gives it. A project folder is not
 * an SB3, so the folder keeps the state as `.tw-plus/workspace.json` and gives it back when it opens.
 */
export interface FolderScreenState {
    /** The text to write, or nothing to leave the file as it is. */
    serialize(): string | undefined;
    /** Use this text for the next project load. */
    prepareLoad(text: string | undefined): void;
    applyFolderUpdate?(previous: string | undefined, text: string): boolean;
    /** Add a slice, here the explorer's tree. Returns a function that removes it. */
    register?(key: string, slice: {capture(): unknown; apply?(value: unknown): void}): () => void;
}

const screenStateMaxBytes = 512 * 1024;
type ReadableScreenState = {kind: 'missing'} | {kind: 'present'; text: string; version: string};
type ScreenStateRead = ReadableScreenState | {kind: 'unavailable'};
type ScreenStateSave = 'complete' | 'deferred';

/** Read only the metadata while the saved workspace is unchanged. */
async function readScreenState(directory: FileSystemDirectoryHandle,
    cached?: Extract<ReadableScreenState, {kind: 'present'}>): Promise<ScreenStateRead> {
    let handle: FileSystemFileHandle;
    try {
        handle = await (await directory.getDirectoryHandle(editorDirectory)).getFileHandle(screenStateFile);
    } catch (error) {
        return error instanceof DOMException && error.name === 'NotFoundError' ? {kind: 'missing'} : {kind: 'unavailable'};
    }
    try {
        const file = await handle.getFile();
        if (file.size > screenStateMaxBytes) return {kind: 'unavailable'};
        const version = fileVersion(file);
        return cached?.version === version ? cached : {kind: 'present', version, text: await file.text()};
    } catch {
        // The handle can become unreadable during a concurrent write or replacement.
        return {kind: 'unavailable'};
    }
}

/** The slices of a screen state, to tell whether only the time of the save changed. */
const slicesOf = (text: string | undefined) => {
    try { return JSON.stringify(JSON.parse(text!).slices); } catch { return undefined; }
};

type ExclusiveWritableOptions = FileSystemCreateWritableOptions & {mode?: 'exclusive'};

/** Commit the workspace only if the version read for this save still matches the disk. */
async function writeScreenStateText(directory: FileSystemDirectoryHandle, previous: ReadableScreenState, text: string,
    canWrite: () => boolean): Promise<ScreenStateSave> {
    try {
        const folder = await directory.getDirectoryHandle(editorDirectory, {create: previous.kind === 'missing'});
        const handle = await folder.getFileHandle(screenStateFile, {create: previous.kind === 'missing'});
        const options: ExclusiveWritableOptions = {mode: 'exclusive'};
        const writable = await handle.createWritable(options);
        try {
            await writable.write(new TextEncoder().encode(text));
            const latest = await readScreenState(directory);
            // Creating a missing file leaves an empty file on disk until the writable commits.
            const unchanged = latest.kind === 'present' && (previous.kind === 'present' ?
                latest.version === previous.version && latest.text === previous.text : latest.text === '');
            if (!unchanged || !canWrite()) {
                await writable.abort();
                return 'deferred';
            }
            await writable.close();
            return 'complete';
        } catch (error) {
            await writable.abort().catch(() => {});
            throw error;
        }
    } catch {
        return 'deferred';
    }
}

export interface FolderVM {
    runtime: {
        storage: Storage;
        targets?: readonly ReloadTarget[];
        getTargetForStage(): object | null;
        on(event: 'PROJECT_LOADED', listener: () => void): void;
        off(event: 'PROJECT_LOADED', listener: () => void): void;
    };
    on(event: 'PROJECT_CHANGED', listener: () => void): void;
    off(event: 'PROJECT_CHANGED', listener: () => void): void;
    quit(): void;
    loadProject(project: string, options?: {replaceLegacyExtensions: boolean}): Promise<unknown>;
    toJSON(target?: string, options?: {allowOptimization: boolean}): string;
    emitTargetsUpdate?(emitProjectChanged: boolean): void;
    assets?: readonly (Asset | null | undefined)[];
    renderer?: {draw(): void};
}

type FileSystemPicker = (options: {id: string; mode: 'readwrite'}) => Promise<FileSystemDirectoryHandle>;
export type PickerWindow = Window & {showDirectoryPicker?: FileSystemPicker};

const storageReaders = new WeakMap<Storage, {assets: Map<string, Asset> | null}>();
const readerFor = (storage: Storage) => {
    const existing = storageReaders.get(storage);
    if (existing) return existing;
    const reader: {assets: Map<string, Asset> | null} = {assets: null};
    storage.addHelper({load(type, id, format) {
        const asset = reader.assets?.get(assetKey(type, id, format));
        return asset ? Promise.resolve(asset) : null;
    }}, 101);
    storageReaders.set(storage, reader);
    return reader;
};

export interface FolderHost {
    /** Optional read-only repository information for the browser-folder picker. */
    describeBrowserRepository?: import('./browser-project-dialog.js').DescribeBrowserRepository;
    isProjectDirty(): boolean;
    beforeLoad(): void;
    onOpened(title: string): void;
    onSaved(): void;
    saveWithLock?<T>(save: () => Promise<T>): Promise<T>;
    /**
     * Asks the user a yes-or-no question. Without it, the question opens in the shared Plus dialog frame
     * (`confirmDialog` of turbowarp-plus-editor-windows).
     */
    confirm?: import('./ask.js').Ask;
    blockReload?: {
        isRunning(): boolean;
        subscribe(listener: () => void): () => void;
        onApplied(targets: readonly ReloadTarget[]): void;
        /**
         * The VM's sb3 `deserializeBlocks`. With it, changes that add, remove or reconnect blocks replace the
         * changed scripts in place; without it they need the whole project reloaded.
         */
        deserializeBlocks?: DeserializeBlocks;
        assetLoaders?: AssetReloadLoaders;
        /**
         * Shows the comparisons in `request` and resolves with the chosen action's id, or `null` when closed.
         * With it, unsaved edits are compared with the folder before the user chooses to replace them.
         */
        compareChanges?(request: ComparisonRequest): Promise<string | null>;
    };
    screenState?: FolderScreenState;
}

/** A titled comparison of two project.source.json texts; `null` stands for a version that cannot be shown. */
export type ComparisonSection = {title: string; before: string | null; after: string | null};
export type ComparisonRequest = {
    title: string; description: string; notes: string[]; sections: ComparisonSection[];
    actions: {id: string; label: string}[]; closeLabel: string;
};
/** The last version loaded or saved, the Editor's edits as Save would write them, and the folder now. */
export type Comparison = {base: string; editor: string | null; disk: string | null};

// `stable` turns true when a second scan confirms the pending change.
type Edits = {kind: 'values'; changes: ReturnType<typeof planBlockReload>} |
    {kind: 'scripts'; changes: ReturnType<typeof planScriptReload>} |
    {kind: 'assets'; changes: ReturnType<typeof planAssetReload>};
type AssetReloadReason = 'assetScope' | 'assetLoadFailed' | 'assetValidation';
type PendingUpdate = {update: FolderUpdate; edits: Edits | null; stable: boolean; source?: FolderSource; reason?: AssetReloadReason};
type Pending = PendingUpdate | 'structure' | 'waiting' | 'asset-waiting' | 'asset-invalid';
/** The folder to open, and the folder the user chose for it, which defaults to `directory`. */
export type Chosen = {directory: FileSystemDirectoryHandle; root?: FileSystemDirectoryHandle};
/** What the folder holds once another tab that shares this project has saved the edits this tab had then. */
type SharedSave = {baseline: Project; ids: string[] | undefined; project: Project; embedded: FolderSource['embedded'];
    palette: FolderSource['palette']; states: ReadonlyMap<string, Uint8Array>; extensions: ReadonlyMap<string, Uint8Array>};
type Session = {source: FolderSource; sharedSave?: SharedSave;
    /** The copy loaded by `keepOpen` differs from the folder, and the user has not agreed to write it there. */
    sharedCopyDiffers?: boolean; root: FileSystemDirectoryHandle; baseline: Project; ids: string[] | undefined;
    stage: object; pending: Pending | null; screenStateText: string | undefined;
    verifyContents?: boolean; screenStateCache?: Extract<ReadableScreenState, {kind: 'present'}>; pendingScreenSave?: number};
export type ExternalChangeCheck = 'changed' | 'unchanged' | 'unavailable';
/**
 * `ready`: the change can be applied in place: values, positions, scripts or asset replacements.
 * `full`: the change needs the whole project reloaded.
 * `waiting`: an external write looks incomplete and is checked again. `dirty`, `running` and `busy` hold the change.
 */
export type ReloadState = 'ready' | 'full' | 'waiting' | 'dirty' | 'running' | 'busy' | null;
/** What the reload command does for the pending change, regardless of whether it may run now. */
export type ReloadKind = 'partial' | 'full' | null;
/**
 * `opened`: the folder's project is loaded. `cancelled`: nothing was opened, as when the user closed the picker or kept
 * unsaved edits. `not-project`: the folder's root lacks `project.source.json`, `sb3-source.json` or
 * `embedded-extensions.json`, so it is not a project folder and nothing was opened either.
 */
export type OpenResult = 'opened' | 'cancelled' | 'not-project';
type SaveResult = {status: 'saved' | 'unchanged'; sourceRemoved: string[]; screenState: ScreenStateSave};
type SaveDirectory = {directory: FileSystemDirectoryHandle; files: Map<string, Uint8Array>; prefix: string};

type VMAsset = {assetId: string; dataFormat: string; data?: Uint8Array};
const sameFiles = (a: ReadonlyMap<string, Uint8Array>, b: ReadonlyMap<string, Uint8Array>) =>
    a.size === b.size && [...a].every(([name, data]) => b.has(name) && sameBytes(data, b.get(name)!));
const samePalette = (a: FolderSource['palette'], b: FolderSource['palette']) =>
    a && b ? sameBytes(encodePalette(a), encodePalette(b)) : !a === !b;
const encodeJson = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

// The folder uses source format 2 exactly when it has palette settings, and format 1 otherwise.
function saveManifest(source: FolderSource, added: Iterable<string>, removed: readonly string[], palette: boolean, records: boolean) {
    const {blockPalette: _, ...value} = JSON.parse(new TextDecoder().decode(source.files.get(manifestFile))) as JsonObject;
    const entries = (value.archiveEntries as string[]).filter(name => !removed.includes(name) &&
        // The toolchain refuses to build an SB3 that lists records the folder no longer has.
        (records || name !== extensionLocksEntry));
    // Same key order as the toolchain writes: the palette file comes last.
    return encodeJson({...value, formatVersion: palette ? 2 : 1, archiveEntries: [...entries, ...added],
        ...palette ? {blockPalette: paletteFile} : {}});
}

export function createFolderSession(vm: FolderVM, host: FolderHost) {
    let current: Session | null = null;
    // Told when a folder opens or closes, and after a save, so a view of the folder can read it again.
    const listeners = new Set<() => void>();
    const notify = () => {for (const listener of [...listeners]) listener();};
    const setCurrent = (session: Session | null) => {
        if (current === session) return;
        current = session;
        notify();
    };
    let busy = false;
    let disposed = false;
    let revision = 0;
    let scanning: Promise<boolean> | null = null;
    let forceScreenRead = false;
    const snapshot = () => parseProject(vm.toJSON(undefined, {allowOptimization: false}));
    type RuntimeTarget = {id?: string; isStage: boolean; isOriginal: boolean; getName(): string; sprite?: {
        costumes?: readonly {asset?: VMAsset}[]; sounds?: readonly {asset?: VMAsset}[];
    }};
    const runtimeTargets = () => (vm.runtime.targets ?? []) as readonly RuntimeTarget[];
    // Runtime ids in the order of the project's targets, so a renamed sprite is still the same sprite.
    const identify = (project: Project): string[] | undefined => {
        const ids = new Map<string, string>();
        for (const target of runtimeTargets()) {
            if (target.isOriginal && target.id) ids.set(target.isStage ? 'stage' : `sprite:${target.getName()}`, target.id);
        }
        const result = project.targets.map(target => ids.get(target.isStage ? 'stage' : `sprite:${target.name}`));
        return result.every((id): id is string => id !== undefined) ? result : undefined;
    };
    const identity = (session: Session, edited: Project) => {
        const after = identify(edited);
        return session.ids && after ? {before: session.ids, after} : undefined;
    };
    // Writes a whole file and, for a file the folder already had, checks the folder before the write takes effect.
    // A new file is empty until then, so it is checked by the writes that follow it instead.
    const writeChecked = async (session: Session, handle: FileSystemFileHandle, data: Uint8Array, existing: boolean) => {
        const options = (existing ? {mode: 'exclusive'} : {}) as FileSystemCreateWritableOptions;
        const writable = await handle.createWritable(options);
        try {
            await writable.write(data as Uint8Array<ArrayBuffer>);
            if (existing) await assertFolderUnchanged(session.source);
            active(session);
            await writable.close();
        } catch (error) {
            await writable.abort().catch(() => {});
            throw error;
        }
    };
    // The bytes of an asset the Editor holds, such as a costume added since the folder was opened.
    const assetData = (name: string, kind: AssetKind) => {
        if (kind === 'fonts') {
            return vm.assets?.find(asset => asset && `${asset.assetId}.${asset.dataFormat}` === name)?.data;
        }
        for (const target of runtimeTargets()) {
            for (const entry of [...target.sprite?.costumes ?? [], ...target.sprite?.sounds ?? []]) {
                const asset = entry.asset;
                if (asset && `${asset.assetId}.${asset.dataFormat}` === name && asset.data) return asset.data;
            }
        }
        return null;
    };
    const editListeners = new Set<() => void>();
    const notifyEdits = () => {for (const listener of [...editListeners]) listener();};
    const changed = () => {revision++; notifyEdits();};
    const planSave = (session: Session, edited: Project) => {
        const {source} = session;
        // Edits apply to the project as the VM saw it, with palette comments in full, so that a renamed sprite keeps
        // its settings. The comments then move back to block-palette.json for the folder.
        // Actor state documents likewise move back to their files in actor-states/.
        const expanded = projectChanges(expandStates(expandPalette(source.project, source.palette), source.stateBytes),
            session.baseline, edited, identity(session, edited));
        const paletteCollapsed = expanded ? collapsePalette(expanded) : null;
        const statesCollapsed = paletteCollapsed ? collapseStates(paletteCollapsed.project) : null;
        const collapsed = paletteCollapsed && statesCollapsed ? {project: statesCollapsed.project, document: paletteCollapsed.document} : null;
        const states = statesCollapsed ? statesCollapsed.files : source.stateBytes;
        const stateWrites = [...states].filter(([name, bytes]) => {
            const previous = source.stateBytes.get(name);
            return !previous || !sameBytes(previous, bytes);
        });
        const stateRemoved = [...source.stateBytes.keys()].filter(name => !states.has(name));
        // A change to palette settings alone leaves the project file as it was.
        const result = collapsed && !equal(collapsed.project, source.project) ? collapsed.project : null;
        const palette = collapsed ? collapsed.document : source.palette;
        const paletteBytes = palette ? encodePalette(palette) : null;
        const previousPalette = source.files.get(paletteFile) ?? null;
        const paletteChanged = paletteBytes === null ? previousPalette !== null :
            previousPalette === null || !sameBytes(paletteBytes, previousPalette);
        const extensionSave = planExtensionSave(source, result ?? source.project);
        const needed = projectAssets(extensionSave.project);
        const added = [...needed].filter(([name]) => !source.bytes.has(name));
        const removed = [...source.bytes.keys()].filter(name => !needed.has(name));
        // The manifest changes with the asset list, when the folder moves between format 1 and 2, and when the last
        // origin record of an extension goes with the code it was for.
        const manifestChanged = (hasOriginRecords(source.embedded) && !hasOriginRecords(extensionSave.embedded)) || added.length > 0 || removed.length > 0 || (paletteBytes === null) !== (previousPalette === null);
        return {result, extensionSave, added, removed, palette, paletteBytes, paletteChanged, manifestChanged, states, stateWrites, stateRemoved};
    };
    // Another tab's save looks like an external change here. It is taken over without touching the VM, and only when
    // the folder holds exactly what this tab would have written, so a real external change is still reported.
    const adoptSharedSave = async (session: Session, mayAdopt: () => boolean) => {
        const shared = session.sharedSave;
        const {source} = session;
        if (!shared) return false;
        let next: FolderSource;
        try {
            next = await readFolder(source.directory, vm.runtime.storage);
        } catch (error) {
            if (error instanceof FolderError || error instanceof DOMException) return false;
            throw error;
        }
        if (session.sharedSave !== shared || session.source !== source || !mayAdopt() ||
            !equal(next.project, shared.project) || !equal(next.embedded, shared.embedded) ||
            !samePalette(next.palette, shared.palette) || !sameFiles(next.stateBytes, shared.states) ||
            !sameFiles(next.extensionBytes, shared.extensions)) return false;
        session.source = next;
        session.baseline = shared.baseline;
        session.ids = shared.ids;
        session.pending = null;
        session.verifyContents = false;
        session.sharedSave = undefined;
        session.sharedCopyDiffers = false;
        return true;
    };
    // The explorer's tree from the folder's screen state. It can arrive before or after the folder is current.
    let expectingTree = false;
    let pendingTree: ExplorerTreeState | undefined;
    const unregisterTree = host.screenState?.register?.('projectFolder', {
        capture: () => current ? readExplorerState(current.source.directory) : undefined,
        apply(value) {
            const tree = parseExplorerState(value);
            if (!tree) return;
            if (current) writeExplorerState(current.source.directory, tree, true);
            else if (expectingTree) pendingTree = tree;
        }
    });
    const applyScreenStateUpdate = (session: Session, disk: ScreenStateRead) => {
        if (disk.kind !== 'present') {
            session.screenStateCache = undefined;
            return;
        }
        if (disk.text === session.screenStateText ||
            host.screenState?.applyFolderUpdate?.(session.screenStateText, disk.text)) {
            session.screenStateText = disk.text;
            session.screenStateCache = disk;
        } else session.screenStateCache = undefined;
    };
    const saveScreenState = async (session: Session, editRevision?: number): Promise<ScreenStateSave> => {
        const screen = host.screenState;
        if (!screen || screen.serialize() === undefined) return 'complete';
        const directory = session.source.directory;
        const canWrite = () => !disposed && current === session && vm.runtime.getTargetForStage() === session.stage &&
            (editRevision === undefined || revision === editRevision);
        const disk = await readScreenState(directory);
        if (!canWrite() || disk.kind === 'unavailable') return 'deferred';
        if (disk.kind === 'present' && slicesOf(disk.text) === undefined) return 'deferred';
        // Preserve external changes to a slice the Editor did not edit, even before the next scan.
        applyScreenStateUpdate(session, disk);
        const text = screen.serialize();
        if (text === undefined) return 'complete';
        if (disk.kind === 'present' && slicesOf(disk.text) === slicesOf(text)) return 'complete';
        const saved = await writeScreenStateText(directory, disk, text, canWrite);
        if (saved === 'complete') {
            session.screenStateText = text;
            session.screenStateCache = undefined;
        }
        return saved;
    };
    const finishSave = async (session: Session, saveRevision: number) => {
        const screenState = await saveScreenState(session);
        session.pendingScreenSave = screenState === 'deferred' ? saveRevision : undefined;
        if (screenState === 'complete' && current === session && revision === saveRevision) host.onSaved();
        return screenState;
    };
    const differsFromFolder = (session: Session, edited: Project) => {
        const {result, extensionSave, paletteChanged, manifestChanged, stateWrites, stateRemoved} = planSave(session, edited);
        return result !== null || paletteChanged || manifestChanged || extensionSave.manifestChanged || extensionSave.writes.size > 0 ||
            stateWrites.length > 0 || stateRemoved.length > 0;
    };
    let keeping: Session | null = null;
    const loaded = () => {if (!keeping || keeping !== current) setCurrent(null);};
    vm.runtime.on('PROJECT_LOADED', loaded);
    vm.on('PROJECT_CHANGED', changed);
    const active = (session: Session) => {
        if (disposed || current !== session || vm.runtime.getTargetForStage() !== session.stage) {
            throw new FolderError('conflict');
        }
    };
    const dispose = () => {
        disposed = true;
        setCurrent(null);
        listeners.clear();
        editListeners.clear();
        vm.runtime.off('PROJECT_LOADED', loaded);
        vm.off('PROJECT_CHANGED', changed);
        unregisterTree?.();
    };
    // A folder without the project files at its root is no project folder; one with them that cannot be read is broken.
    const readProject = async (directory: FileSystemDirectoryHandle) =>
        await isProjectFolder(directory) ? readFolder(directory, vm.runtime.storage) : 'not-project' as const;
    const openFrom = async (
        getDirectory: () => Promise<Chosen | null>,
        confirmReplace: () => boolean | Promise<boolean>,
        prepare: (directory: FileSystemDirectoryHandle) => Promise<FolderSource | 'not-project' | null> = readProject,
        stillCurrent = () => true
    ): Promise<OpenResult> => {
        if (disposed || busy) return 'cancelled';
        busy = true;
        const priorStage = vm.runtime.getTargetForStage();
        try {
            const chosen = await getDirectory();
            if (!chosen || disposed) return 'cancelled';
            const storage = vm.runtime.storage;
            const source = await prepare(chosen.directory);
            // The open project stays as it is, and the user is not asked about unsaved edits.
            if (source === 'not-project') return disposed ? 'cancelled' : 'not-project';
            if (!source || disposed || !stillCurrent() || vm.runtime.getTargetForStage() !== priorStage) return 'cancelled';
            if (host.isProjectDirty()) {
                if (!await confirmReplace()) return 'cancelled';
                // The question may stay open while the folder, the project or the session changes.
                if (disposed || !stillCurrent() || vm.runtime.getTargetForStage() !== priorStage) return 'cancelled';
            }
            host.beforeLoad();
            setCurrent(null);
            const reader = readerFor(storage);
            const assets = source.storageAssets;
            reader.assets = assets;
            let stage: object | null;
            const directory = source.directory;
            pendingTree = undefined;
            expectingTree = true;
            let screenStateCache: Session['screenStateCache'];
            try {
                if (host.screenState) {
                    const disk = await readScreenState(directory);
                    if (disk.kind === 'present') screenStateCache = disk;
                    host.screenState.prepareLoad(screenStateCache?.text);
                }
                vm.quit();
                await vm.loadProject(source.loadText, {replaceLegacyExtensions: true});
                stage = vm.runtime.getTargetForStage();
            } finally {
                if (reader.assets === assets) reader.assets = null;
            }
            if (disposed || !stage || vm.runtime.getTargetForStage() !== stage) return 'cancelled';
            host.onOpened(chosen.directory.name);
            const baseline = snapshot();
            setCurrent({source, root: chosen.root ?? chosen.directory, stage, baseline, ids: identify(baseline), pending: null,
                screenStateText: screenStateCache?.text, screenStateCache});
            // The tree may come with the load or right after it; once the folder is current, it is written there.
            expectingTree = false;
            if (pendingTree) writeExplorerState(directory, pendingTree, true);
            pendingTree = undefined;
            vm.renderer?.draw();
            return 'opened';
        } finally {
            busy = false;
        }
    };
    // Value and position edits keep every VM block. Other script changes replace only the changed scripts.
    const planEdits = (before: Project, after: Project): Edits | null => {
        try {
            return {kind: 'values', changes: planBlockReload(before, after)};
        } catch (error) {
            if (!(error instanceof FolderError)) throw error;
        }
        if (!host.blockReload?.deserializeBlocks) return null;
        try {
            return {kind: 'scripts', changes: planScriptReload(before, after)};
        } catch (error) {
            if (!(error instanceof FolderError)) throw error;
            return null;
        }
    };
    const readAssetUpdate = async (source: FolderSource, previous: Pending | null,
        versionsToCache: Map<string, string>): Promise<Session['pending']> => {
        const storage = vm.runtime.storage;
        let next: FolderSource;
        try {
            next = await readFolder(source.directory, storage);
        } catch (error) {
            if (error instanceof FolderError) {
                if (error.reason !== 'asset') return 'structure';
                return previous === 'asset-waiting' || previous === 'asset-invalid' ? 'asset-invalid' : 'asset-waiting';
            }
            return 'waiting';
        }
        if (sameFolderContents(source, next)) {
            for (const [path, version] of next.versions) versionsToCache.set(path, version);
            return null;
        }
        if (previous && typeof previous === 'object' && previous.source && sameFolderContents(previous.source, next)) {
            return {...previous, source: next, stable: true};
        }
        if (!changedAssetLists(source.project, next.project)) return 'structure';
        const update = {project: next.project, bytes: next.files.get(projectFile)!, version: next.versions.get(projectFile)!};
        try {
            return {update, edits: {kind: 'assets', changes: planAssetReload(source, next, storage)},
                source: next, stable: false};
        } catch (error) {
            if (!(error instanceof FolderError)) throw error;
            return {update, edits: null, source: next, stable: true, reason: 'assetScope'};
        }
    };
    const readUpdate = async (session: Session, versionsToCache: Map<string, string>,
        verifyContents = session.verifyContents): Promise<Session['pending']> => {
        const previous = typeof session.pending === 'object' ? session.pending : null;
        const update = await readFolderUpdate(session.source, previous?.update ?? null, versionsToCache, verifyContents);
        if (host.blockReload?.assetLoaders && (update === 'structure' ||
            (update && typeof update !== 'string' && changedAssetLists(session.source.project, update.project)))) {
            return readAssetUpdate(session.source, session.pending, versionsToCache);
        }
        if (!update || typeof update === 'string') return update;
        if (previous?.update === update) return {...previous, stable: true};
        return {update, edits: planEdits(session.source.project, update.project), stable: false};
    };
    const reloadKind = (): ReloadKind => {
        const pending = current?.pending;
        if (!pending || pending === 'waiting' || pending === 'asset-waiting') return null;
        return pending === 'structure' || pending === 'asset-invalid' || pending.edits === null ? 'full' : 'partial';
    };
    const reloadState = (): ReloadState => {
        const pending = current?.pending;
        if (!pending) return null;
        if (busy) return 'busy';
        if (pending === 'waiting' || pending === 'asset-waiting') return 'waiting';
        if (host.isProjectDirty()) return 'dirty';
        if (host.blockReload?.isRunning()) return 'running';
        return reloadKind() === 'full' ? 'full' : 'ready';
    };
    const canApply = () => !host.isProjectDirty() && !host.blockReload?.isRunning();
    const scan = (session: Session, readScreen?: Promise<ScreenStateRead>, verifyContents = session.verifyContents) => {
        const {baseline, source} = session;
        const previousScreenState = session.screenStateText;
        const versionsToCache = new Map<string, string>();
        scanning = Promise.all([readUpdate(session, versionsToCache, verifyContents), readScreen]).then(async ([pending, disk]) => {
            const mayApply = () => current === session && session.baseline === baseline && session.source === source && !busy &&
                vm.runtime.getTargetForStage() === session.stage;
            if (!mayApply()) return false;
            if (pending && session.sharedSave && await adoptSharedSave(session, mayApply)) {
                notify();
                return false;
            }
            if (!mayApply()) return false;
            for (const [path, version] of versionsToCache) source.versions.set(path, version);
            session.pending = pending;
            session.verifyContents = pending !== null && verifyContents;
            if (disk && !pending && session.screenStateText === previousScreenState && !host.isProjectDirty()) {
                applyScreenStateUpdate(session, disk);
            }
            return false;
        }).finally(() => {scanning = null;});
        return scanning;
    };
    return {
        detach() {setCurrent(null);},
        /**
         * Runs `load`, which loads this same project into the VM again, and keeps the folder open: the next save still
         * writes the difference from the folder. The folder closes when the load fails. The loaded copy can hold another
         * tab's unsaved edits, or be older than the folder; when it differs, `confirmSave` asks before the next save.
         */
        async keepOpen<T>(load: () => Promise<T>): Promise<T> {
            const session = current;
            if (!session || busy || keeping) return load();
            keeping = session;
            busy = true;
            const screen = host.screenState;
            // Without this the load would take the default layout, and the next save would write it to the folder.
            screen?.prepareLoad(screen.serialize() ?? session.screenStateText);
            try {
                const result = await load();
                const stage = vm.runtime.getTargetForStage();
                if (current === session) {
                    if (stage) {
                        session.stage = stage;
                        session.ids = identify(session.baseline);
                        session.sharedSave = undefined;
                        try {
                            const edited = snapshot();
                            session.sharedCopyDiffers = differsFromFolder(session, edited);
                            if (!session.sharedCopyDiffers) {
                                session.baseline = edited;
                                session.ids = identify(edited);
                            }
                        } catch (error) {
                            if (!(error instanceof FolderError)) throw error;
                            session.sharedCopyDiffers = true;
                        }
                    } else setCurrent(null);
                }
                return result;
            } catch (error) {
                if (current === session) setCurrent(null);
                throw error;
            } finally {
                keeping = null;
                busy = false;
                notifyEdits();
            }
        },
        /** Another tab saved this project to the folder while the VM here held the same contents. */
        noteSharedSave() {
            const session = current;
            if (!session || busy) return;
            session.sharedSave = undefined;
            try {
                const edited = snapshot();
                const ids = identify(edited);
                // The folder as this tab knows it already has these contents.
                if (!differsFromFolder(session, edited)) {
                    session.sharedCopyDiffers = false;
                    return;
                }
                const {extensionSave, palette, states} = planSave(session, edited);
                const extensions = new Map([...session.source.extensionBytes, ...extensionSave.writes]);
                for (const name of extensionSave.removed) extensions.delete(name);
                session.sharedSave = {baseline: edited, ids, project: extensionSave.project, embedded: extensionSave.embedded,
                    palette, states, extensions};
                // Read the folder again before offering or applying a change found before this save was known.
                session.pending = null;
            } catch (error) {
                if (!(error instanceof FolderError)) throw error;
            }
        },
        /** Calls `listener` when a folder opens or closes, and after a save. Returns the function that stops it. */
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {listeners.delete(listener);};
        },
        subscribeEdits(listener: () => void) {
            editListeners.add(listener);
            return () => {editListeners.delete(listener);};
        },
        /** Files affected by the pending save. A save in progress still owns its baseline. */
        unsavedPaths(): ReadonlySet<string> | null {
            if (busy) return null;
            const paths = new Set<string>();
            if (!current) return paths;
            try {
                const {result, extensionSave, added, removed, paletteChanged, manifestChanged, stateWrites, stateRemoved} =
                    planSave(current, snapshot());
                if (result) paths.add(projectFile);
                if (extensionSave.manifestChanged) paths.add(extensionsFile);
                if (manifestChanged) paths.add(manifestFile);
                if (paletteChanged) paths.add(paletteFile);
                for (const name of [...added.map(([name]) => name), ...removed]) paths.add(`assets/${name}`);
                for (const name of [...extensionSave.writes.keys(), ...extensionSave.removed]) paths.add(`extensions/${name}`);
                for (const name of [...stateWrites.map(([name]) => name), ...stateRemoved]) paths.add(`${stateDirectory}/${name}`);
            } catch (error) {
                if (!(error instanceof FolderError)) throw error;
                if (host.isProjectDirty()) paths.add(projectFile);
            }
            return paths;
        },
        /** The bytes the next save would write, null for a deletion, or undefined when no preview is available. */
        readUnsavedFile(path: string): Uint8Array | null | undefined {
            if (!current || busy) return;
            try {
                const {result, extensionSave, added, removed, paletteBytes, paletteChanged, manifestChanged, stateWrites, stateRemoved} =
                    planSave(current, snapshot());
                if (path === projectFile && result) return encodeJson(extensionSave.project);
                if (path === extensionsFile && extensionSave.manifestChanged) return encodeJson(extensionSave.embedded);
                if (path === manifestFile && manifestChanged)
                    return saveManifest(current.source, added.map(([name]) => name), removed, paletteBytes !== null,
                        hasOriginRecords(extensionSave.embedded));
                if (path === paletteFile && paletteChanged) return paletteBytes;
                if (path.startsWith('assets/')) {
                    const name = path.slice('assets/'.length);
                    if (removed.includes(name)) return null;
                    const kind = added.find(([asset]) => asset === name)?.[1];
                    if (kind) return assetData(name, kind) ?? undefined;
                }
                if (path.startsWith('extensions/')) {
                    const name = path.slice('extensions/'.length);
                    return extensionSave.removed.includes(name) ? null : extensionSave.writes.get(name);
                }
                if (path.startsWith(`${stateDirectory}/`)) {
                    const name = path.slice(stateDirectory.length + 1);
                    return stateRemoved.includes(name) ? null : stateWrites.find(([state]) => state === name)?.[1];
                }
            } catch (error) {
                if (!(error instanceof FolderError)) throw error;
            }
        },
        get canSave() {return current !== null;},
        get busy() {return busy;},
        get reloadState() {return reloadState();},
        get reloadKind() {return reloadKind();},
        get reloadReason(): AssetReloadReason | undefined {
            const pending = current?.pending;
            return pending === 'asset-waiting' || pending === 'asset-invalid' ? 'assetValidation' :
                typeof pending === 'object' ? pending?.reason : undefined;
        },
        /** A partial change that has stayed the same across two scans and may be applied without asking. */
        get canAutoReload() {
            const pending = current?.pending;
            return reloadState() === 'ready' && typeof pending === 'object' && pending !== null && pending.stable;
        },
        /** True while a change is new or looks incomplete, so a host can look again sooner than its interval. */
        get settling() {
            const pending = current?.pending;
            return pending === 'waiting' || pending === 'asset-waiting' || (typeof pending === 'object' && pending !== null && !pending.stable);
        },
        /** Identifies the pending contents, including successive changes with identical file metadata. */
        get pendingUpdate() {
            const pending = current?.pending;
            return typeof pending === 'object' && pending !== null ? pending.update : null;
        },
        get directory() {return current?.source.directory ?? null;},
        /** The folder the user chose: `directory` itself, unless a host gave another one to `openDirectory`. */
        get root() {return current?.root ?? null;},
        fileAdded(directory: FileSystemDirectoryHandle) {
            if (current?.source.directory === directory) notify();
        },
        async mutate(directory: FileSystemDirectoryHandle, operation: (guard: () => void) => Promise<void>) {
            const session = current;
            if (!session || busy || session.source.directory !== directory) throw new FolderError('conflict');
            const guard = () => active(session);
            guard();
            busy = true;
            try {
                await operation(guard);
            } finally {
                busy = false;
                if (current === session) notify();
            }
        },
        /**
         * Reads what to compare before unsaved edits are replaced. `editor` is `null` when the edits cannot be
         * written to the folder, and `disk` when the folder's project file cannot be read.
         */
        async comparison(): Promise<Comparison | null> {
            const session = current;
            if (!session) return null;
            const decoder = new TextDecoder();
            const base = decoder.decode(session.source.files.get(projectFile));
            let editor: string | null;
            try {
                const {result, extensionSave} = planSave(session, snapshot());
                editor = result ? `${JSON.stringify(extensionSave.project, null, 2)}\n` : base;
            } catch (error) {
                if (!(error instanceof FolderError)) throw error;
                editor = null;
            }
            let disk: string | null;
            try {
                const file = await (await session.source.directory.getFileHandle(projectFile)).getFile();
                disk = decoder.decode(new Uint8Array(await file.arrayBuffer()));
            } catch {
                disk = null;
            }
            return current === session ? {base, editor, disk} : null;
        },
        async checkForChanges(): Promise<ExternalChangeCheck> {
            const session = current;
            if (disposed || busy || !session || !host.blockReload) return 'unavailable';
            // Keep a manual check distinct from an in-flight metadata probe.
            while (scanning) await scanning;
            if (disposed || current !== session || busy) return 'unavailable';
            const baseline = session.baseline;
            const previousScreenState = session.screenStateText;
            let readScreen: Promise<ScreenStateRead> | undefined;
            if (host.screenState?.applyFolderUpdate) {
                // An unapplied workspace change must be read again once the project is ready for it.
                session.screenStateCache = undefined;
                if (!host.isProjectDirty()) readScreen = readScreenState(session.source.directory);
            }
            await scan(session, readScreen, true);
            if (disposed || current !== session || session.baseline !== baseline || busy ||
                vm.runtime.getTargetForStage() !== session.stage) return 'unavailable';
            return session.pending || session.screenStateText !== previousScreenState ? 'changed' : 'unchanged';
        },
        refresh(force = false, retrySave = (save: () => Promise<ScreenStateSave>) => save()): Promise<boolean> {
            forceScreenRead ||= force;
            if (disposed || busy || !current || !host.blockReload) return Promise.resolve(false);
            if (scanning) return scanning;
            const session = current;
            if (session.pendingScreenSave === revision) {
                const editRevision = revision;
                const save = () => saveScreenState(session, editRevision);
                busy = true;
                scanning = Promise.resolve().then(() => retrySave(save)).then(status => {
                    if (status !== 'complete' || current !== session || revision !== editRevision) return false;
                    session.pendingScreenSave = undefined;
                    host.onSaved();
                    notify();
                    return true;
                }).finally(() => {busy = false; scanning = null;});
                return scanning;
            }
            let readScreen: Promise<ScreenStateRead> | undefined;
            if (host.screenState?.applyFolderUpdate && !host.isProjectDirty()) {
                if (forceScreenRead) session.screenStateCache = undefined;
                forceScreenRead = false;
                readScreen = readScreenState(session.source.directory, session.screenStateCache);
            }
            return scan(session, readScreen);
        },
        async reload(): Promise<boolean> {
            if (!current || reloadState() !== 'ready' || !host.blockReload) return false;
            const {blockReload} = host;
            const session = current;
            const before = session.pending;
            if (!before || typeof before !== 'object') return false;
            active(session);
            busy = true;
            try {
                const editRevision = revision;
                const versionsToCache = new Map<string, string>();
                const pending = await readUpdate(session, versionsToCache);
                if (current !== session || disposed || vm.runtime.getTargetForStage() !== session.stage) return false;
                for (const [path, version] of versionsToCache) session.source.versions.set(path, version);
                session.pending = pending;
                session.verifyContents = pending !== null && session.verifyContents;
                if (!pending || typeof pending === 'string' || pending.update !== before.update || pending.edits === null ||
                    editRevision !== revision || !canApply()) {
                    return false;
                }
                let targets: readonly ReloadTarget[] = [];
                const {edits} = pending;
                try {
                    if (edits.kind === 'assets') {
                        const mayApply = () => current === session && !disposed && vm.runtime.getTargetForStage() === session.stage &&
                            editRevision === revision && canApply();
                        let stale = false;
                        const source = pending.source!;
                        const applied = await applyAssetReload(vm.runtime, blockReload.assetLoaders!, edits.changes,
                            session.baseline, session.ids, async () => {
                                if (!mayApply()) return false;
                                try {
                                    await assertFolderUnchanged(source);
                                } catch {
                                    stale = true;
                                    return false;
                                }
                                return mayApply();
                            }, () => vm.emitTargetsUpdate?.(false), touched => {
                                const baseline = snapshot();
                                const ids = identify(baseline);
                                blockReload.onApplied(touched);
                                return {targets: touched, baseline, ids};
                            });
                        if (!applied) {
                            if (stale && current === session) session.pending = 'asset-waiting';
                            return false;
                        }
                        ({baseline: session.baseline, ids: session.ids} = applied.result);
                        session.source = source;
                    } else {
                        targets = edits.kind === 'values' ? applyBlockReload(vm.runtime.targets ?? [], edits.changes) :
                            applyScriptReload((vm.runtime.targets ?? []) as readonly ScriptReloadTarget[], edits.changes,
                                blockReload.deserializeBlocks!);
                        session.baseline = snapshot();
                        session.ids = identify(session.baseline);
                        session.source.project = pending.update.project;
                        session.source.files.set(projectFile, pending.update.bytes);
                        session.source.versions.set(projectFile, pending.update.version);
                    }
                } catch (error) {
                    // After a refused or failed in-place change, offer the whole reload instead of retrying it.
                    if (edits.kind === 'assets') {
                        if (current === session) session.pending = {...pending, edits: null, reason: 'assetLoadFailed'};
                        return false;
                    }
                    session.pending = {...pending, edits: null};
                    throw error;
                }
                session.pending = null;
                session.verifyContents = false;
                if (edits.kind !== 'assets') blockReload.onApplied(targets);
                notify();
                return true;
            } finally {
                busy = false;
                notifyEdits();
            }
        },
        /**
         * Reads the open folder again and replaces the project, for changes a partial reload cannot apply. Unsaved
         * edits are discarded only when `confirmReplace` agrees. The VM is left untouched while a project runs.
         */
        reloadAll(confirmReplace: () => boolean | Promise<boolean>): Promise<OpenResult> {
            const session = current;
            if (!session || !session.pending || session.pending === 'waiting' || session.pending === 'asset-waiting' ||
                host.blockReload?.isRunning()) {
                return Promise.resolve('cancelled');
            }
            // The open folder is a project folder already; when it no longer is one, the error tells what is missing.
            return openFrom(() => Promise.resolve(current === session ? {directory: session.source.directory, root: session.root} : null),
                confirmReplace, async directory => {
                    const source = await readFolder(directory, vm.runtime.storage);
                    await assertFolderUnchanged(source);
                    return source;
                }, () => current === session && !host.blockReload?.isRunning());
        },
        /**
         * `pick` gives the folder to open and, when a host located the project in another folder the user chose, that
         * folder as `root`. Resolves with `not-project` when the folder is not a project folder.
         */
        open(pick: (options: {id: string; mode: 'readwrite'}) => Promise<Chosen>, confirmReplace: () => boolean | Promise<boolean>): Promise<OpenResult> {
            return openFrom(async () => {
                try {
                    return await pick({id: 'turbowarp-plus-project-folder', mode: 'readwrite'});
                } catch (error) {
                    if (error instanceof DOMException && error.name === 'AbortError') return null;
                    throw error;
                }
            }, confirmReplace);
        },
        /**
         * Opens the project at the root of `directory`, or resolves with `not-project` and changes nothing when the
         * folder is not a project folder. `root` is the folder the user chose, for a host that located the project in
         * it; it defaults to `directory`.
         */
        openDirectory(directory: FileSystemDirectoryHandle, confirmReplace: () => boolean | Promise<boolean>,
            root?: FileSystemDirectoryHandle): Promise<OpenResult> {
            return openFrom(() => Promise.resolve({directory, root}), confirmReplace);
        },
        createFromSnapshot(selectDestination: () => Promise<{directory: FileSystemDirectoryHandle; overwrite: boolean} | null>,
            prepareFiles: () => Promise<ReadonlyMap<string, Uint8Array>>, isCurrent: () => boolean): Promise<OpenResult> {
            const stage = vm.runtime.getTargetForStage();
            let savedRevision: number | undefined;
            const currentProject = () => !disposed && vm.runtime.getTargetForStage() === stage &&
                (savedRevision === undefined || revision === savedRevision) && isCurrent();
            let overwrite = false;
            return openFrom(async () => {
                const destination = await selectDestination();
                overwrite = destination?.overwrite ?? false;
                return destination ? {directory: destination.directory} : null;
            }, currentProject, async directory => {
                if (!currentProject()) return null;
                savedRevision = revision;
                const files = await prepareFiles();
                if (!currentProject()) return null;
                return createProjectFolder({directory, files, storage: vm.runtime.storage, overwrite, current: currentProject});
            }, currentProject);
        },
        /** Asks once before a shared copy that differs from the folder is saved over it. True when the save may go on. */
        async confirmSave(ask: () => boolean | Promise<boolean>): Promise<boolean> {
            const session = current;
            if (!session?.sharedCopyDiffers || busy) return true;
            const mayGoOn = () => current === session && !busy && vm.runtime.getTargetForStage() === session.stage;
            if (session.sharedSave) await adoptSharedSave(session, mayGoOn);
            if (session.sharedCopyDiffers && mayGoOn()) {
                if (!await ask()) return false;
                session.sharedCopyDiffers = false;
            }
            return true;
        },
        async save(): Promise<SaveResult> {
            if (!current || busy) throw new FolderError('conflict');
            const session = current;
            active(session);
            busy = true;
            try {
                if (session.sharedSave) {
                    await adoptSharedSave(session, () => current === session && vm.runtime.getTargetForStage() === session.stage);
                    active(session);
                }
                if (session.sharedCopyDiffers) throw new FolderError('conflict');
                const saveRevision = revision;
                const edited = snapshot();
                const ids = identify(edited);
                const {result, extensionSave, added: newAssets, removed, palette, paletteBytes, paletteChanged, manifestChanged,
                    stateWrites, stateRemoved} = planSave(session, edited);
                await assertFolderUnchanged(session.source);
                active(session);
                const {source} = session;
                const added = new Map<string, Uint8Array>();
                for (const [name, kind] of newAssets) {
                    const data = assetData(name, kind);
                    if (!data) return unsupported(`The data of ${name} is not in Plus Editor`);
                    const [id, format] = name.split('.');
                    const asset = vm.runtime.storage.createAsset(assetTypeFor(vm.runtime.storage, kind, format), format, data.slice(), null, true);
                    if (asset.assetId !== id) return unsupported(`Asset hash mismatch: ${name}`);
                    added.set(name, data);
                }
                if (!result && !removed.length && !extensionSave.removed.length && !paletteChanged && !manifestChanged &&
                    !stateWrites.length && !stateRemoved.length) {
                    const screenState = await finishSave(session, saveRevision);
                    notify();
                    return {status: 'unchanged', sourceRemoved: [], screenState};
                }
                const manifest = manifestChanged ? saveManifest(source, added.keys(), removed, paletteBytes !== null,
                    hasOriginRecords(extensionSave.embedded)) : null;
                const root = {directory: source.directory, files: source.files, prefix: ''};
                const assets = {directory: await source.directory.getDirectoryHandle('assets', {create: true}), files: source.bytes, prefix: 'assets/'};
                const extensions = {directory: await source.directory.getDirectoryHandle('extensions', {create: true}),
                    files: source.extensionBytes, prefix: 'extensions/'};
                // Only a project with actor state documents has the directory; a save that removes them all keeps it.
                const stateFolder = stateWrites.length || stateRemoved.length ?
                    await source.directory.getDirectoryHandle(stateDirectory, {create: true}) : null;
                const states = {directory: stateFolder ?? source.directory, files: source.stateBytes, prefix: `${stateDirectory}/`};
                const undo: (() => Promise<void>)[] = [];
                const write = async ({directory, files, prefix}: SaveDirectory, name: string, data: Uint8Array) => {
                    const previous = files.get(name);
                    if (!previous) {
                        const existing = await directory.getFileHandle(name).catch(error => {
                            if (error instanceof DOMException && error.name === 'NotFoundError') return null;
                            throw error;
                        });
                        if (existing) throw new FolderError('conflict');
                    }
                    const handle = await directory.getFileHandle(name, previous ? undefined : {create: true});
                    const key = prefix + name;
                    const previousVersion = source.versions.get(key);
                    let committed = false;
                    undo.push(async () => {
                        let version = previousVersion;
                        try {
                            if (!committed && previous) return;
                            const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
                            if (!sameBytes(bytes, committed ? data : new Uint8Array())) return;
                            if (previous) {
                                const writable = await handle.createWritable();
                                try {
                                    await writable.write(previous as Uint8Array<ArrayBuffer>);
                                    await writable.close();
                                } catch (error) {
                                    await writable.abort().catch(() => {});
                                    throw error;
                                }
                                version = fileVersion(await handle.getFile());
                            } else {
                                await directory.removeEntry(name);
                            }
                        } finally {
                            // If restoration failed, keep the old expectations so the next save reports a conflict.
                            if (previous) files.set(name, previous);
                            else files.delete(name);
                            if (version === undefined) source.versions.delete(key);
                            else source.versions.set(key, version);
                        }
                    });
                    await writeChecked(session, handle, data, previous !== undefined);
                    committed = true;
                    files.set(name, data);
                    source.versions.set(key, fileVersion(await handle.getFile()));
                };
                // Write the files that will be referenced before publishing the new manifests and project.
                try {
                    for (const [name, data] of added) await write(assets, name, data);
                    for (const [name, data] of extensionSave.writes) await write(extensions, name, data);
                    for (const [name, data] of stateWrites) await write(states, name, data);
                    if (paletteBytes && paletteChanged) await write(root, paletteFile, paletteBytes);
                    if (manifest) await write(root, manifestFile, manifest);
                    if (extensionSave.manifestChanged) {
                        await write(root, extensionsFile, encodeJson(extensionSave.embedded));
                    }
                    if (result) await write(root, projectFile, encodeJson(extensionSave.project));
                } catch (error) {
                    for (const restore of undo.reverse()) await restore().catch(() => {});
                    throw error;
                }
                source.project = extensionSave.project;
                source.embedded = extensionSave.embedded;
                source.palette = palette;
                const removedRoot = paletteBytes === null && paletteChanged ? [paletteFile] : [];
                for (const [{directory, files, prefix}, names] of
                    [[root, removedRoot], [assets, removed], [extensions, extensionSave.removed],
                        [states, stateFolder ? stateRemoved : []]] as const) {
                    for (const name of names) {
                        try {
                            const file = await (await directory.getFileHandle(name)).getFile();
                            if (!sameBytes(new Uint8Array(await file.arrayBuffer()), files.get(name)!)) continue;
                            await directory.removeEntry(name);
                        } catch (error) {
                            // The next save retries cleanup.
                            if (!(error instanceof DOMException && error.name === 'NotFoundError')) continue;
                        }
                        files.delete(name);
                        source.versions.delete(prefix + name);
                    }
                }
                session.baseline = edited;
                session.ids = ids;
                session.sharedSave = undefined;
                session.pending = null;
                session.verifyContents = false;
                const screenState = await finishSave(session, saveRevision);
                notify();
                return {status: 'saved', sourceRemoved: extensionSave.sourceRemoved, screenState};
            } finally {
                busy = false;
                notifyEdits();
            }
        },
        dispose
    };
}
