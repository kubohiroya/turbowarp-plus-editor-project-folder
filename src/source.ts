import {actorStateDirectory, applyBlockPaletteComments, blockPaletteFile, extractActorStates, extractBlockPalette,
    hasActorStateReference, resolveActorStates, resolveBlockPaletteReferences, serializeBlockPaletteDocument,
    validateBlockPaletteDocument, validateSourceFiles} from '@kubohiroya/sb3-toolchain/browser';
import type {BlockPaletteDocument} from '@kubohiroya/sb3-toolchain/browser';

export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};
export type JsonObject = {[key: string]: Json};
export type Project = JsonObject & {targets: Target[]};
type Target = JsonObject & {isStage: boolean; name: string};

export const projectFile = 'project.source.json';
export const manifestFile = 'sb3-source.json';
export const extensionsFile = 'embedded-extensions.json';
/** The files at the root of every project folder, the ones `readFolder` reads before anything else. */
export const projectFolderFiles = [projectFile, manifestFile, extensionsFile] as const;
/** The ZIP entry of the Editor's screen state, which sb3-toolchain lists in `archiveEntries`. */
const screenStateEntry = 'tw-plus/workspace.json';
/** Where an SB3 keeps the origin records. The folder has them in `embedded-extensions.json`. */
export const extensionLocksEntry = 'tw-plus/extension-locks.json';
/** Block palette settings of source format 2. Format 1 folders have no such file. */
export const paletteFile = blockPaletteFile;
const embeddedReference = 'embedded-extension:';
/** The directory of actor state documents, one YAML file each, which `project.source.json` refers to. */
export const stateDirectory = actorStateDirectory;

export class FolderError extends Error {
    code: 'conflict' | 'unsupported';
    readonly reason?: 'asset';
    constructor(code: FolderError['code'], detail?: string, reason?: 'asset') {
        super(detail ?? code);
        this.code = code;
        this.reason = reason;
    }
}

export const unsupported = (detail: string, reason?: FolderError['reason']): never => {
    throw new FolderError('unsupported', detail, reason);
};
export const isObject = (value: Json | undefined): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const readObject = (text: string): JsonObject => {
    const value = JSON.parse(text);
    if (!isObject(value)) return unsupported('Expected a JSON object');
    return value;
};
const targetKey = (target: Target) => target.isStage ? 'stage' : `sprite:${target.name}`;

export function parseProject(text: string): Project {
    const project = readObject(text);
    if (!Array.isArray(project.targets)) return unsupported('Missing targets');
    const keys = new Set<string>();
    let stages = 0;
    for (const target of project.targets) {
        if (!isObject(target) || typeof target.isStage !== 'boolean' || typeof target.name !== 'string') {
            return unsupported('Invalid target');
        }
        const key = targetKey(target as Target);
        if (keys.has(key)) return unsupported('Ambiguous target names');
        keys.add(key);
        if (target.isStage) stages++;
        if (target.blocks !== undefined && !isObject(target.blocks)) return unsupported('Invalid blocks');
        if (target.comments !== undefined && !isObject(target.comments)) return unsupported('Invalid comments');
    }
    if (stages !== 1) return unsupported('Expected one stage');
    return project as Project;
}

export interface AssetType {name: string}
export interface Asset {assetId: string; dataFormat: string; data: Uint8Array}
export interface Storage {
    AssetType: {Sound: AssetType; ImageVector: AssetType; ImageBitmap: AssetType; Font?: AssetType};
    createAsset(type: AssetType, format: string, data: Uint8Array, id: null, generateId: true): Asset;
    addHelper(helper: {load(type: AssetType, id: string, format: string): Promise<Asset> | null}, priority: number): void;
}

type FolderFiles = {
    versions: Map<string, string>;
    files: Map<string, Uint8Array>;
    directory: FileSystemDirectoryHandle;
    bytes: Map<string, Uint8Array>;
    extensionBytes: Map<string, Uint8Array>;
    /** The files in `actor-states/`, by file name. */
    stateBytes: Map<string, Uint8Array>;
};
export type FolderSource = FolderFiles & {
    project: Project;
    loadText: string;
    storageAssets: Map<string, Asset>;
    embedded: ExtensionManifest;
    /** The folder's `block-palette.json`, or null for a format 1 folder. */
    palette: BlockPaletteDocument | null;
};

// The toolchain reports a broken palette with a plain Error; the Editor treats it as an unsupported folder.
const palette = <T>(action: () => T): T => {
    try {
        return action();
    } catch (error) {
        if (error instanceof FolderError) throw error;
        return unsupported(`Invalid block palette settings: ${error instanceof Error ? error.message : String(error)}`);
    }
};
type ToolchainProject = Parameters<typeof extractBlockPalette>[0];
/** A copy of a folder project with each palette reference turned back into its comment text, as the VM loads it. */
export const expandPalette = (project: Project, document: BlockPaletteDocument | null): Project => {
    if (!document) return project;
    const copy = structuredClone(project);
    palette(() => applyBlockPaletteComments(copy as ToolchainProject, document));
    return copy;
};
/**
 * Moves palette comments from a project in the Editor's form into `block-palette.json` and returns the folder form
 * of the project with the document, or a null document when no sprite or the stage has palette settings.
 */
export const collapsePalette = (project: Project): {project: Project; document: BlockPaletteDocument | null} => {
    const copy = structuredClone(project);
    const {document} = palette(() => extractBlockPalette(copy as ToolchainProject));
    return {project: copy, document};
};

// The toolchain reports broken actor state files with a plain Error; the Editor treats it as an unsupported folder.
const actorStates = <T>(action: () => T): T => {
    try {
        return action();
    } catch (error) {
        if (error instanceof FolderError) throw error;
        return unsupported(`Invalid actor state files: ${error instanceof Error ? error.message : String(error)}`);
    }
};
const statePaths = (files: ReadonlyMap<string, Uint8Array>) =>
    new Map([...files].map(([name, bytes]) => [`${stateDirectory}/${name}`, bytes]));
/** A copy of a folder project with the actor state files put back into its extension storage, as the VM loads it. */
export const expandStates = (project: Project, files: ReadonlyMap<string, Uint8Array>): Project => {
    if (!files.size && !hasActorStateReference(project as ToolchainProject)) return project;
    const copy = structuredClone(project);
    actorStates(() => resolveActorStates(copy as ToolchainProject, statePaths(files)));
    return copy;
};
/** Moves the actor state documents of a project in the Editor's form into files, by file name. */
export const collapseStates = (project: Project): {project: Project; files: Map<string, Uint8Array>} => {
    const copy = structuredClone(project);
    const extracted = extractActorStates(copy as ToolchainProject);
    const files = new Map([...extracted].map(([path, bytes]) => [path.slice(stateDirectory.length + 1), bytes]));
    return {project: copy, files};
};
export const actorStateReferenceChanged = (before: Project, after: Project) =>
    hasActorStateReference(before as ToolchainProject) !== hasActorStateReference(after as ToolchainProject);
export const encodePalette = (document: BlockPaletteDocument) => new TextEncoder().encode(serializeBlockPaletteDocument(document));

const getFile = async (dir: FileSystemDirectoryHandle | null, name: string) =>
    dir ? (await dir.getFileHandle(name)).getFile() : unsupported(`Missing folder for ${name}`);
export const fileVersion = (file: File) => `${file.size}:${file.lastModified}`;
const fileBytes = async (file: File) => new Uint8Array(await file.arrayBuffer());
const readBytes = async (dir: FileSystemDirectoryHandle | null, name: string) => fileBytes(await getFile(dir, name));
/**
 * Chromium keeps the data of an open writable in `<name>.crswap` beside the file until it closes. A save checks the
 * folder while it rewrites an extension or actor state file in place, so that swap file is not a source file.
 */
const isSwapFile = (name: string) => name.endsWith('.crswap');
const readNames = async (dir: FileSystemDirectoryHandle | null) => {
    const names = new Set<string>();
    if (!dir) return names;
    // Directory iteration is available alongside the picker, but absent from older DOM typings.
    for await (const entry of (dir as FileSystemDirectoryHandle & {values(): AsyncIterable<FileSystemHandle>}).values()) {
        if (entry.kind !== 'file') return unsupported('Nested entries are outside the supported source format');
        if (!isSwapFile(entry.name)) names.add(entry.name);
    }
    return names;
};
// Git does not retain empty asset or extension directories.
const readDirectory = (dir: FileSystemDirectoryHandle, name: string) => dir.getDirectoryHandle(name).catch(error => {
    if (error instanceof DOMException && error.name === 'NotFoundError') return null;
    throw error;
});
const sameNames = (actual: Set<string>, expected: Iterable<string>) => {
    const expectedNames = new Set(expected);
    return actual.size === expectedNames.size && [...actual].every(name => expectedNames.has(name));
};

export type AssetKind = 'costumes' | 'sounds' | 'fonts';

export const assetTypeFor = (storage: Storage, kind: AssetKind, format: string): AssetType => {
    if (kind === 'fonts') return storage.AssetType.Font ?? unsupported('The editor does not support font assets');
    if (kind === 'sounds') return storage.AssetType.Sound;
    return format === 'svg' ? storage.AssetType.ImageVector : storage.AssetType.ImageBitmap;
};
export const assetKey = (type: AssetType, id: string, format: string) => `${type.name}/${id}.${format}`;

type DataUrlMetadata = {mediaType: string; parameters: string[]; encoding: 'base64' | 'percent'};
type EmbeddedExtension = JsonObject & DataUrlMetadata & {id: string; path: string};
type ExtensionBundle = JsonObject & {id: string; members: string[]};
type ExtensionManifest = JsonObject & {extensions: EmbeddedExtension[]; extensionBundles?: ExtensionBundle[]};

const extensionPath = (id: string) => {
    if (!/^[A-Za-z0-9._-]+$/u.test(id)) return unsupported(`Embedded extension ID cannot be used as a filename: ${id}`);
    return `extensions/${id}.js`;
};
const validUrlPart = (part: Json | undefined): part is string => typeof part === 'string' && part.length > 0 && !/[;,\r\n]/u.test(part);
const extensionURLs = (project: Project) => {
    const urls = project.extensionURLs === undefined ? {} : project.extensionURLs;
    if (!isObject(urls) || Object.values(urls).some(url => typeof url !== 'string')) return unsupported('Invalid extensionURLs');
    return urls as Record<string, string>;
};
const apiManifestName = (entry: EmbeddedExtension): string | undefined => {
    if (entry.source === undefined) return;
    if (!isObject(entry.source)) return unsupported(`Invalid source for embedded extension: ${entry.id}`);
    const api = entry.source.apiManifest;
    if (api === undefined) return;
    const name = `${entry.id}.manifest.json`;
    if (!isObject(api) || api.path !== `extensions/${name}`) return unsupported(`Invalid API manifest path: ${entry.id}`);
    return name;
};
const extensionNames = (entries: EmbeddedExtension[]) => entries.flatMap(entry => {
    const script = `${entry.id}.js`;
    const api = apiManifestName(entry);
    return api === undefined ? [script] : [script, api];
});

/** Whether the folder records where the code of any of its extensions came from. */
export const hasOriginRecords = (embedded: ExtensionManifest) => embedded.extensions.some(entry => entry.artifactLock !== undefined) ||
    (Array.isArray(embedded.referencedExtensions) && embedded.referencedExtensions.length > 0);

function validateExtensions(project: Project, value: JsonObject): ExtensionManifest {
    // Format 2 records where the code came from. `readFolder` has the toolchain check those records.
    if ((value.formatVersion !== 1 && value.formatVersion !== 2) || !Array.isArray(value.extensions)) {
        return unsupported('Invalid embedded extension manifest');
    }
    const urls = extensionURLs(project);
    const ids = new Set<string>();
    for (const entry of value.extensions) {
        if (!isObject(entry) || typeof entry.id !== 'string' || ids.has(entry.id) ||
            entry.path !== extensionPath(entry.id) || !validUrlPart(entry.mediaType) ||
            !Array.isArray(entry.parameters) || !entry.parameters.every(validUrlPart) ||
            (entry.encoding !== 'base64' && entry.encoding !== 'percent') ||
            !Object.hasOwn(urls, entry.id) || urls[entry.id] !== embeddedReference + entry.path) {
            return unsupported('Invalid embedded extension entry or project reference');
        }
        ids.add(entry.id);
    }
    for (const [id, url] of Object.entries(urls)) {
        if (url.startsWith('data:') || (url.startsWith(embeddedReference) && !ids.has(id))) {
            return unsupported(`Invalid embedded extension reference: ${id}`);
        }
    }
    if (value.extensionBundles !== undefined) {
        if (!Array.isArray(value.extensionBundles)) return unsupported('Invalid extensionBundles');
        const bundleIds = new Set<string>();
        const members = new Set<string>();
        for (const bundle of value.extensionBundles) {
            if (!isObject(bundle) || typeof bundle.id !== 'string' || !/^[a-z0-9]+$/u.test(bundle.id) ||
                ids.has(bundle.id) || bundleIds.has(bundle.id) || typeof bundle.name !== 'string' ||
                !bundle.name.trim() || /[\r\n]/u.test(bundle.name) ||
                !Array.isArray(bundle.members) || bundle.members.length < 2) {
                return unsupported('Invalid extension bundle');
            }
            bundleIds.add(bundle.id);
            for (const member of bundle.members) {
                if (typeof member !== 'string' || !/^[a-z0-9]+$/u.test(member) || !ids.has(member) || members.has(member)) {
                    return unsupported(`Invalid member of extension bundle: ${bundle.id}`);
                }
                members.add(member);
            }
        }
    }
    return value as ExtensionManifest;
}

function encodeDataUrl(entry: EmbeddedExtension, bytes: Uint8Array): string {
    const metadata = [entry.mediaType, ...entry.parameters].join(';');
    if (entry.encoding === 'percent') {
        const payload = Array.from(bytes, byte => `%${byte.toString(16).padStart(2, '0').toUpperCase()}`).join('');
        return `data:${metadata},${payload}`;
    }
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return `data:${metadata};base64,${btoa(binary)}`;
}

function decodeDataUrl(id: string, url: string): {metadata: DataUrlMetadata; bytes: Uint8Array} {
    const comma = url.indexOf(',');
    if (comma === -1) return unsupported(`Invalid data URL for embedded extension: ${id}`);
    const [type, ...parameters] = url.slice('data:'.length, comma).split(';');
    const mediaType = type || 'text/plain';
    const base64 = parameters.indexOf('base64');
    if (base64 !== -1) parameters.splice(base64, 1);
    const encoding = base64 === -1 ? 'percent' : 'base64';
    if (!validUrlPart(mediaType) || !parameters.every(validUrlPart) || parameters.includes('base64')) {
        return unsupported(`Invalid data URL metadata for embedded extension: ${id}`);
    }
    const payload = url.slice(comma + 1);
    try {
        if (encoding === 'percent') {
            return {metadata: {mediaType, parameters, encoding}, bytes: new TextEncoder().encode(decodeURIComponent(payload))};
        }
        if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(payload)) throw new Error('Invalid base64');
        const binary = atob(payload.replace(/=+$/u, ''));
        return {metadata: {mediaType, parameters, encoding}, bytes: Uint8Array.from(binary, char => char.charCodeAt(0))};
    } catch {
        return unsupported(`Invalid data URL payload for embedded extension: ${id}`);
    }
}

function hasSandboxedNoticeRequirement(bundle: ExtensionBundle, entry: EmbeddedExtension, bytes: Uint8Array): boolean {
    let requirement;
    if (bundle.buildMode === 'module') {
        const source = entry.source;
        if (isObject(source) && isObject(source.module)) requirement = source.module.unsandboxed;
    } else {
        const script = new TextDecoder().decode(bytes);
        requirement = /^\/\/ Unsandboxed: (.+)\r?$/mu.exec(script)?.[1].trim();
    }
    return requirement === 'required' || requirement === 'optional';
}

export function planExtensionSave(source: FolderSource, project: Project) {
    const urls = {...extensionURLs(project)};
    const entries = new Map(source.embedded.extensions.map(entry => [entry.id, entry]));
    const writes = new Map<string, Uint8Array>();
    const sourceRemoved: string[] = [];
    for (const [id, entry] of entries) {
        if (!Object.hasOwn(urls, id) || (!urls[id].startsWith('data:') && urls[id] !== embeddedReference + entry.path)) entries.delete(id);
    }
    for (const [id, url] of Object.entries(urls)) {
        if (!url.startsWith('data:')) continue;
        const path = extensionPath(id);
        const {metadata, bytes} = decodeDataUrl(id, url);
        const name = `${id}.js`;
        const previous = entries.get(id);
        urls[id] = embeddedReference + path;
        if (!previous || !sameBytes(source.extensionBytes.get(name)!, bytes)) {
            const entry: EmbeddedExtension = {...previous, id, path, ...metadata};
            // The record names the bytes it was made from, so it does not apply to the new code.
            delete entry.artifactLock;
            if (entry.source !== undefined) {
                delete entry.source;
                sourceRemoved.push(id);
            }
            entries.set(id, entry);
            writes.set(name, bytes);
        }
    }
    const embedded: ExtensionManifest = {...source.embedded, extensions: [...entries.values()]};
    if (embedded.extensionBundles) {
        embedded.extensionBundles = embedded.extensionBundles.flatMap(bundle => {
            const members = bundle.members.filter(id => entries.has(id) &&
                // Module bundles need a managed npm module for each member.
                !(bundle.buildMode === 'module' && sourceRemoved.includes(id)));
            if (members.length < 2) return [];
            const updated: ExtensionBundle = {...bundle, members};
            const changed = members.length !== bundle.members.length || members.some(id => writes.has(`${id}.js`));
            if (updated.sandboxedNotice !== undefined && changed && !members.some(id => {
                const name = `${id}.js`;
                return hasSandboxedNoticeRequirement(updated, entries.get(id)!, writes.get(name) ?? source.extensionBytes.get(name)!);
            })) {
                delete updated.sandboxedNotice;
            }
            return [updated];
        });
    }
    const result = project.extensionURLs === undefined ? project : {...project, extensionURLs: urls};
    validateExtensions(result, embedded);
    const names = new Set(extensionNames(embedded.extensions));
    return {project: result, embedded, manifestChanged: !equal(embedded, source.embedded), writes, sourceRemoved,
        removed: [...source.extensionBytes.keys()].filter(name => !names.has(name))};
}

export async function readFolder(directory: FileSystemDirectoryHandle, storage: Storage): Promise<FolderSource> {
    const versions = new Map<string, string>();
    const readEntry = async (dir: FileSystemDirectoryHandle | null, name: string, prefix = '') => {
        const file = await getFile(dir, name);
        versions.set(prefix + name, fileVersion(file));
        return [name, await fileBytes(file)] as const;
    };
    const files = new Map(await Promise.all(projectFolderFiles.map(name => readEntry(directory, name))));
    const decoder = new TextDecoder('utf-8', {fatal: true});
    const projectText = decoder.decode(files.get(projectFile));
    const project = parseProject(projectText);
    const manifest = readObject(decoder.decode(files.get(manifestFile)));
    const embedded = readObject(decoder.decode(files.get(extensionsFile)));
    // Format 2 adds block-palette.json, and only a folder with palette settings uses it.
    const formatVersion = manifest.formatVersion;
    if ((formatVersion !== 1 && formatVersion !== 2) || manifest.project !== projectFile ||
        manifest.embeddedExtensions !== extensionsFile || manifest.assetsDirectory !== 'assets' ||
        !Array.isArray(manifest.archiveEntries) ||
        (formatVersion === 1 ? manifest.blockPalette !== undefined : manifest.blockPalette !== paletteFile)) {
        return unsupported('Expected an sb3-toolchain v1 or v2 folder');
    }
    let paletteDocument: BlockPaletteDocument | null = null;
    if (formatVersion === 2) {
        const [, paletteBytes] = await readEntry(directory, paletteFile);
        files.set(paletteFile, paletteBytes);
        paletteDocument = palette(() => validateBlockPaletteDocument(readObject(decoder.decode(paletteBytes))));
    }
    palette(() => resolveBlockPaletteReferences(project as ToolchainProject, paletteDocument));
    const extensionManifest = validateExtensions(project, embedded);
    const references = projectAssets(project);
    const expected = new Set(['project.json', ...references.keys()]);
    // sb3-toolchain lists the Editor's screen state and the origin records among the entries; they are not assets.
    const listed = (manifest.archiveEntries as string[]).filter(name => name !== screenStateEntry && name !== extensionLocksEntry);
    if (listed.length !== expected.size || !sameNames(new Set(listed), expected)) {
        return unsupported('Asset references and archiveEntries do not match', 'asset');
    }
    expected.delete('project.json');
    const [assets, extensions, states] = await Promise.all([readDirectory(directory, 'assets'),
        readDirectory(directory, 'extensions'), readDirectory(directory, stateDirectory)]);
    const scripts = extensionNames(extensionManifest.extensions);
    if (!sameNames(await readNames(assets), expected)) return unsupported('Unexpected or missing asset files', 'asset');
    if (!sameNames(await readNames(extensions), scripts)) return unsupported('Unexpected or missing source files');
    const bytes = new Map(await Promise.all([...expected].map(name => readEntry(assets, name, 'assets/'))));
    const extensionBytes = new Map(await Promise.all(scripts.map(name => readEntry(extensions, name, 'extensions/'))));
    const stateBytes = new Map(await Promise.all([...await readNames(states)].sort()
        .map(name => readEntry(states, name, `${stateDirectory}/`))));
    if (project.turboWarpPlus !== undefined || embedded.formatVersion === 2) {
        // Only the toolchain decides which Plus references and origin records the folder can represent.
        // Pass the same bytes we are about to open, without resolving or approving any code.
        const snapshot = new Map(files);
        for (const [name, data] of bytes) snapshot.set(`assets/${name}`, data);
        for (const [name, data] of extensionBytes) snapshot.set(`extensions/${name}`, data);
        for (const [name, data] of stateBytes) snapshot.set(`${stateDirectory}/${name}`, data);
        try {
            validateSourceFiles(snapshot);
        } catch (error) {
            return unsupported(error instanceof Error ? error.message : String(error));
        }
    }
    const loaded = expandStates(expandPalette(project, paletteDocument), stateBytes);
    const loadText = extensionManifest.extensions.length ? JSON.stringify({...loaded, extensionURLs: {
        ...extensionURLs(project),
        ...Object.fromEntries(extensionManifest.extensions.map(entry =>
            [entry.id, encodeDataUrl(entry, extensionBytes.get(`${entry.id}.js`)!)]))
    }}) : loaded !== project ? JSON.stringify(loaded) : projectText;
    const storageAssets = new Map<string, Asset>();
    for (const [name, kind] of references) {
        const [id, format] = name.split('.');
        const type = assetTypeFor(storage, kind, format);
        const asset = storage.createAsset(type, format, bytes.get(name)!.slice(), null, true);
        if (asset.assetId !== id) return unsupported(`Asset hash mismatch: ${name}`, 'asset');
        storageAssets.set(assetKey(type, id, format), asset);
    }
    return {versions, files, directory, bytes, extensionBytes, stateBytes, project, loadText, storageAssets,
        embedded: extensionManifest, palette: paletteDocument};
}

const missingEntry = (error: unknown) => error instanceof DOMException && ['NotFoundError', 'TypeMismatchError'].includes(error.name);

/**
 * Whether `directory` is a project folder: its root has every file in `projectFolderFiles`. The files are not read, so a
 * project folder may still be broken or unsupported, which `readFolder` reports. Other errors, such as a withdrawn
 * permission, are thrown.
 */
export async function isProjectFolder(directory: FileSystemDirectoryHandle) {
    for (const name of projectFolderFiles) {
        try {
            await directory.getFileHandle(name);
        } catch (error) {
            if (missingEntry(error)) return false;
            throw error;
        }
    }
    return true;
}

export const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);

export type FolderUpdate = {version: string; bytes: Uint8Array; project: Project};
export type DiskChange = FolderUpdate | 'structure' | 'waiting' | null;

// Periodic probes usually use metadata. An explicit content check keeps using bytes until that change is resolved.
export async function readFolderUpdate(source: FolderSource, previous: FolderUpdate | null,
    versionsToCache: Map<string, string>, verifyContents = false): Promise<DiskChange> {
    const {directory, versions} = source;
    try {
        const [assets, extensions, states, project] = await Promise.all([
            readDirectory(directory, 'assets'), readDirectory(directory, 'extensions'), readDirectory(directory, stateDirectory),
            getFile(directory, projectFile)
        ]);
        const [assetNames, extensionNames, stateNames] = await Promise.all([readNames(assets), readNames(extensions), readNames(states)]);
        if (!sameNames(assetNames, source.bytes.keys()) || !sameNames(extensionNames, source.extensionBytes.keys()) ||
            !sameNames(stateNames, source.stateBytes.keys())) return 'structure';
        const unchangedEntry = async (dir: FileSystemDirectoryHandle | null, name: string, path: string, bytes: Uint8Array) => {
            const file = await getFile(dir, name);
            const version = fileVersion(file);
            if (!verifyContents) return version === versions.get(path);
            if (!sameBytes(await fileBytes(file), bytes)) return false;
            if (version !== versions.get(path)) versionsToCache.set(path, version);
            return true;
        };
        const unchanged = await Promise.all([
            ...[...source.files].filter(([name]) => name !== projectFile)
                .map(([name, bytes]) => unchangedEntry(directory, name, name, bytes)),
            ...[...source.bytes].map(([name, bytes]) => unchangedEntry(assets, name, `assets/${name}`, bytes)),
            ...[...source.extensionBytes].map(([name, bytes]) => unchangedEntry(extensions, name, `extensions/${name}`, bytes)),
            ...[...source.stateBytes].map(([name, bytes]) => unchangedEntry(states, name, `${stateDirectory}/${name}`, bytes))
        ]);
        if (unchanged.includes(false)) return 'structure';
        const version = fileVersion(project);
        if (!verifyContents && version === versions.get(projectFile)) return null;
        if (!verifyContents && previous?.version === version) return previous;
        const bytes = await fileBytes(project);
        // An editor may update the timestamp without changing the bytes, including our own save.
        if (sameBytes(bytes, source.files.get(projectFile)!)) {
            if (version !== versions.get(projectFile)) versionsToCache.set(projectFile, version);
            return null;
        }
        if (previous?.version === version && sameBytes(bytes, previous.bytes)) return previous;
        const updated = parseProject(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
        if (!equal(source.project.extensionURLs, updated.extensionURLs) ||
            !equal(source.project.turboWarpPlus, updated.turboWarpPlus) ||
            (source.project.turboWarpPlus !== undefined && !equal(source.project.extensions, updated.extensions)) ||
            actorStateReferenceChanged(source.project, updated)) {
            return 'structure';
        }
        return {version, bytes, project: updated};
    } catch (error) {
        // Well-formed JSON outside the partial scope needs a whole reload. Anything else may be a write in
        // progress, such as truncated JSON or a file replaced between the probe and the read, and is retried.
        return error instanceof FolderError ? 'structure' : 'waiting';
    }
}

export async function assertFolderUnchanged(source: FolderSource) {
    try {
        const [assets, extensions, states] = await Promise.all([
            readDirectory(source.directory, 'assets'), readDirectory(source.directory, 'extensions'),
            readDirectory(source.directory, stateDirectory)
        ]);
        if (!sameNames(await readNames(assets), source.bytes.keys()) ||
            !sameNames(await readNames(extensions), source.extensionBytes.keys()) ||
            !sameNames(await readNames(states), source.stateBytes.keys())) throw new FolderError('conflict');
        for (const [directory, files] of [[source.directory, source.files], [assets, source.bytes], [extensions, source.extensionBytes],
            [states, source.stateBytes]] as const) {
            for (const [name, bytes] of files) {
                if (!sameBytes(await readBytes(directory, name), bytes)) throw new FolderError('conflict');
            }
        }
    } catch (error) {
        if (error instanceof FolderError || (error instanceof DOMException && ['NotFoundError', 'TypeMismatchError'].includes(error.name))) {
            throw new FolderError('conflict');
        }
        throw error;
    }
}

export const equal = (left: Json | undefined, right: Json | undefined): boolean => {
    if (left === right) return true;
    if (Array.isArray(left) && Array.isArray(right)) {
        return left.length === right.length && left.every((item, index) => equal(item, right[index]));
    }
    if (!isObject(left) || !isObject(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length &&
        keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
};

// Items that name themselves (monitors, costumes) must be the same item in the folder and in the Editor.
const sameIdentity = (left: Json, right: Json) => !isObject(left) || !isObject(right) ||
    ['id', 'assetId', 'name', 'opcode'].every(key => !Object.hasOwn(left, key) || !Object.hasOwn(right, key) || equal(left[key], right[key]));
const applyChanges = (source: Json | undefined, before: Json, after: Json): Json => {
    if (equal(before, after)) return source === undefined ? after : source;
    // Lists of the same length, such as costumes or a block input, change item by item to keep unknown fields.
    if (Array.isArray(before) && Array.isArray(after) && Array.isArray(source) &&
        before.length === after.length && source.length === after.length &&
        source.every((item, index) => sameIdentity(item, before[index]))) {
        return after.map((item, index) => applyChanges(source[index], before[index], item));
    }
    if (!isObject(before) || !isObject(after)) return after;
    const result: JsonObject = Object.assign(Object.create(null), isObject(source) ? source : {});
    for (const key of Object.keys(before)) {
        if (!Object.hasOwn(after, key)) delete result[key];
        else if (!equal(before[key], after[key])) {
            result[key] = applyChanges(Object.hasOwn(result, key) ? result[key] : undefined, before[key], after[key]);
        }
    }
    for (const key of Object.keys(after)) {
        if (!Object.hasOwn(before, key)) result[key] = after[key];
    }
    return result;
};

/** The asset files a project refers to, by file name, with the kind of list that refers to each. */
export const projectAssets = (project: Project) => {
    const names = new Map<string, AssetKind>();
    for (const target of project.targets) {
        for (const kind of ['costumes', 'sounds'] as const) {
            const entries = target[kind] ?? [];
            if (!Array.isArray(entries)) return unsupported('Invalid asset list');
            for (const entry of entries) {
                if (!isObject(entry) || typeof entry.assetId !== 'string' || !/^[a-f0-9]{32}$/u.test(entry.assetId) ||
                    typeof entry.dataFormat !== 'string' || entry.md5ext !== `${entry.assetId}.${entry.dataFormat}`) {
                    return unsupported('Invalid asset reference', 'asset');
                }
                const supported = kind === 'sounds' ? /^(wav|mp3)$/u.test(entry.dataFormat) :
                    /^(svg|png|bmp|jpg|jpeg|gif)$/u.test(entry.dataFormat);
                if (!supported) return unsupported(`Unsupported asset reference: ${entry.md5ext}`);
                names.set(entry.md5ext, kind);
            }
        }
    }
    const fonts = project.customFonts ?? [];
    if (!Array.isArray(fonts)) return unsupported('Invalid customFonts list');
    for (const font of fonts) {
        if (!isObject(font) || font.system !== false || font.md5ext === undefined) continue;
        if (typeof font.md5ext !== 'string' || !/^[a-f0-9]{32}\.(ttf|otf|woff2?)$/u.test(font.md5ext)) {
            return unsupported('Invalid font asset reference');
        }
        names.set(font.md5ext, 'fonts');
    }
    return names;
};

/** Runtime ids of the targets, in the order of the project's `targets`, so a renamed sprite stays the same sprite. */
export type TargetIdentity = {before: readonly string[]; after: readonly string[]};

// VM serialization can add a project identity and explicit defaults at load time.
// Compare these against the validated source only. The two VM snapshots must
// still match exactly, and no VM-generated metadata is copied into the folder.
function matchesLoadedManifest(original: Json | undefined, loaded: Json): boolean {
    if (equal(original, loaded)) return true;
    if (!isObject(original) || !isObject(loaded) ||
        !Array.isArray(original.extensions) || !Array.isArray(loaded.extensions)) return false;
    const expected = {...original};
    if (!Object.hasOwn(original, 'uri') && typeof loaded.uri === 'string' &&
        loaded.uri.startsWith('https://kubohiroya.github.io/turbowarp-plus-projects/')) {
        expected.uri = loaded.uri;
    }
    const entries = loaded.extensions;
    expected.extensions = original.extensions.map((entry, i) => {
        const current = entries[i];
        if (!isObject(entry) || !isObject(current)) return entry;
        const normalized = {...entry};
        for (const key of ['capabilities', 'dependencies']) {
            if (!Object.hasOwn(entry, key) && equal(current[key], [])) normalized[key] = [];
        }
        return normalized;
    });
    return equal(expected, loaded);
}

/**
 * Applies the edits between `before` and `after` (both from the VM) to the project read from the folder, keeping the
 * fields and order the VM does not know. Sprites are matched by `identity` (by name without it): a sprite with the
 * same id keeps its folder entry under a new name, and added or removed sprites are added or removed. The asset files
 * the result needs are the caller's to write. Returns `null` without edits.
 */
export function projectChanges(source: Project, before: Project, after: Project, identity?: TargetIdentity): Project | null {
    const beforeIds = identity?.before ?? before.targets.map(targetKey);
    const afterIds = identity?.after ?? after.targets.map(targetKey);
    if (beforeIds.length !== before.targets.length || afterIds.length !== after.targets.length) {
        return unsupported('The targets could not be identified');
    }
    projectAssets(after);
    // Keep the exact descriptor from the validated folder, even when the VM omits
    // it from both snapshots. Changing a reference requires a new validated open.
    if (!equal(before.turboWarpPlus, after.turboWarpPlus) ||
        (after.turboWarpPlus !== undefined && !matchesLoadedManifest(source.turboWarpPlus, after.turboWarpPlus)) ||
        (source.turboWarpPlus !== undefined && (!equal(before.extensions, after.extensions) ||
            !equal(before.extensionURLs, after.extensionURLs)))) {
        return unsupported('Plus extension references cannot be changed during a folder save');
    }
    if (equal(before, after) && equal([...beforeIds], [...afterIds])) return null;
    const {targets: sourceTargets, ...sourceOther} = source;
    const {targets: beforeTargets, ...beforeOther} = before;
    const {targets: afterTargets, ...afterOther} = after;
    const originals = new Map(sourceTargets.map(target => [targetKey(target), target]));
    const previous = new Map(beforeTargets.map((target, index) => [beforeIds[index], target]));
    const targets = afterTargets.map((target, index) => {
        const prior = previous.get(afterIds[index]);
        if (!prior) return target;
        const original = originals.get(targetKey(prior));
        if (!original) return unsupported('The original target could not be identified');
        return applyChanges(original, prior, target) as Target;
    });
    // The folder keeps its own target order unless the Editor added, removed or reordered sprites.
    let ordered = targets;
    if (equal([...beforeIds], [...afterIds])) {
        const position = new Map(sourceTargets.map((target, index) => [targetKey(target), index]));
        const place = (index: number) => position.get(targetKey(beforeTargets[index])) ?? index;
        ordered = targets.map((target, index) => ({target, at: place(index)})).sort((a, b) => a.at - b.at).map(entry => entry.target);
    }
    const other = applyChanges(sourceOther, beforeOther, afterOther) as JsonObject;
    if (!equal(before.extensionURLs, after.extensionURLs)) {
        // The VM only serializes the URLs it knows. Apply its edits to those entries.
        const urls = applyChanges(source.extensionURLs, extensionURLs(before), extensionURLs(after)) as JsonObject;
        if (after.extensionURLs === undefined && !Object.keys(urls).length) delete other.extensionURLs;
        else other.extensionURLs = urls;
    }
    // Keep the folder's key order, with the targets where they were.
    const result: JsonObject = {};
    for (const key of Object.keys(source)) {
        if (key === 'targets') result.targets = ordered;
        else if (Object.hasOwn(other, key)) result[key] = other[key];
    }
    for (const key of Object.keys(other)) if (!Object.hasOwn(result, key)) result[key] = other[key];
    return result as Project;
}
