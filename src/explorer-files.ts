import {hiddenEntry} from './explorer-state.js';
type DirectoryEntries = FileSystemDirectoryHandle & {values(): AsyncIterable<FileSystemHandle>};

export class ExplorerFileError extends Error {
    constructor(readonly code: 'invalidName' | 'exists' | 'invalidDestination' | 'sourceChanged' | 'originalKept' | 'cleanupFailed') {
        super(code);
    }
}

export function parentPath(path: string) {
    return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

function validateName(name: string) {
    if (!name.trim() || name === '.' || name === '..' || hiddenEntry(name) || /[\\/\u0000]/u.test(name)) {
        throw new ExplorerFileError('invalidName');
    }
}

export async function resolveExplorerDirectory(root: FileSystemDirectoryHandle, path: string) {
    let directory = root;
    const parts = path ? path.split('/') : [];
    for (const part of parts) {
        validateName(part);
        directory = await directory.getDirectoryHandle(part);
    }
    if ((await root.resolve(directory))?.join('/') !== path) throw new ExplorerFileError('sourceChanged');
    return directory;
}

export async function explorerNameAvailable(directory: FileSystemDirectoryHandle, name: string) {
    try {
        await directory.getFileHandle(name);
    } catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return true;
        if (!(error instanceof DOMException) || error.name !== 'TypeMismatchError') throw error;
    }
    return false;
}

async function assertUnused(directory: FileSystemDirectoryHandle, name: string) {
    if (!await explorerNameAvailable(directory, name)) throw new ExplorerFileError('exists');
}

export async function createExplorerDirectory(parent: FileSystemDirectoryHandle, name: string, guard: () => void) {
    validateName(name);
    await assertUnused(parent, name);
    guard();
    await parent.getDirectoryHandle(name, {create: true});
}

const sameVersion = (a: File, b: File) => a.size === b.size && a.lastModified === b.lastModified;

async function writeNewFile(directory: FileSystemDirectoryHandle, name: string, file: File, guard: () => void) {
    await assertUnused(directory, name);
    guard();
    const handle = await directory.getFileHandle(name, {create: true});
    const empty = await handle.getFile();
    if (empty.size) throw new ExplorerFileError('exists');
    const options = {mode: 'exclusive'} as FileSystemCreateWritableOptions;
    let stream: FileSystemWritableFileStream | undefined;
    try {
        stream = await handle.createWritable(options);
        await stream.write(file);
        if (!sameVersion(empty, await handle.getFile())) throw new ExplorerFileError('exists');
        guard();
        await stream.close();
    } catch (error) {
        await stream?.abort().catch(() => {});
        try {
            if (sameVersion(empty, await handle.getFile())) await directory.removeEntry(name);
        } catch {
            throw new ExplorerFileError('cleanupFailed');
        }
        throw error;
    }
}

export async function copyExplorerFile(directory: FileSystemDirectoryHandle, file: File, guard: () => void) {
    validateName(file.name);
    await writeNewFile(directory, file.name, file, guard);
}

/**
 * Copy a folder dropped from outside, such as from Finder or File Explorer, into `parent` with everything in it.
 * Entries the tree hides, such as `.git`, are left out. If any part fails, the partial copy is removed.
 */
export async function copyExplorerDirectory(parent: FileSystemDirectoryHandle, source: FileSystemDirectoryHandle,
    guard: () => void) {
    validateName(source.name);
    await assertUnused(parent, source.name);
    guard();
    const destination = await parent.getDirectoryHandle(source.name, {create: true});
    try {
        await copyDirectoryContents(source as DirectoryEntries, destination, guard);
    } catch (error) {
        await removeIncompleteCopy(parent, source.name);
        throw error;
    }
}

async function copyDirectoryContents(source: DirectoryEntries, destination: FileSystemDirectoryHandle, guard: () => void) {
    for await (const handle of source.values()) {
        if (hiddenEntry(handle.name)) continue;
        validateName(handle.name);
        if (handle.kind === 'file') {
            await writeNewFile(destination, handle.name, await (handle as FileSystemFileHandle).getFile(), guard);
            continue;
        }
        guard();
        const directory = await destination.getDirectoryHandle(handle.name, {create: true});
        await copyDirectoryContents(handle as DirectoryEntries, directory, guard);
    }
}

type CopiedEntry ={verify(): Promise<void>; removeSource(): Promise<void>};

async function copyEntry(sourceParent: FileSystemDirectoryHandle, source: FileSystemHandle, parent: FileSystemDirectoryHandle,
    name: string, guard: () => void): Promise<CopiedEntry> {
    validateName(source.name);
    if (source.kind === 'file') {
        const handle = source as FileSystemFileHandle;
        const file = await handle.getFile();
        await writeNewFile(parent, name, file, guard);
        const verify = async () => {
            if (!sameVersion(file, await handle.getFile())) throw new ExplorerFileError('sourceChanged');
        };
        return {verify, async removeSource() {
            await verify();
            guard();
            await sourceParent.removeEntry(source.name);
        }};
    }
    await assertUnused(parent, name);
    guard();
    const destination = await parent.getDirectoryHandle(name, {create: true});
    const directory = source as DirectoryEntries;
    const children = new Map<string, {handle: FileSystemHandle; copy: CopiedEntry}>();
    try {
        for await (const handle of directory.values()) {
            children.set(handle.name, {handle, copy: await copyEntry(directory, handle, destination, handle.name, guard)});
        }
    } catch (error) {
        await removeIncompleteCopy(parent, name);
        throw error;
    }
    const verify = async () => {
        let count = 0;
        for await (const handle of directory.values()) {
            const child = children.get(handle.name);
            if (!child || !await handle.isSameEntry(child.handle)) throw new ExplorerFileError('sourceChanged');
            await child.copy.verify();
            count++;
        }
        if (count !== children.size) throw new ExplorerFileError('sourceChanged');
    };
    return {verify, async removeSource() {
        // Directory iteration may omit inaccessible entries. Only remove entries that were copied.
        for (const {copy} of children.values()) await copy.removeSource();
        guard();
        await sourceParent.removeEntry(source.name);
    }};
}

async function removeIncompleteCopy(parent: FileSystemDirectoryHandle, name: string) {
    try {
        await parent.removeEntry(name, {recursive: true});
    } catch {
        throw new ExplorerFileError('cleanupFailed');
    }
}

export async function renameExplorerEntry(parent: FileSystemDirectoryHandle, entry: {name: string; kind: FileSystemHandleKind},
    name: string, guard: () => void) {
    if (name === entry.name) return;
    await relocateEntry(parent, entry, parent, name, guard);
}

export function canMoveExplorerEntry(path: string, destination: string) {
    return parentPath(path) !== destination && path !== destination && !destination.startsWith(`${path}/`);
}

/** `name`, or `name (2)`, `name (3)`… before the extension while the name is taken. */
export async function unusedName(directory: FileSystemDirectoryHandle, name: string, kind: FileSystemHandleKind) {
    const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let count = 2; !await explorerNameAvailable(directory, candidate); count++) candidate = `${stem} (${count})${extension}`;
    return candidate;
}

/** Copies an entry of the folder into `destination`, under a free name. The original stays. */
export async function duplicateExplorerEntry(root: FileSystemDirectoryHandle,
    entry: {path: string; name: string; kind: FileSystemHandleKind}, destination: FileSystemDirectoryHandle,
    destinationPath: string, guard: () => void) {
    if (destinationPath === entry.path || destinationPath.startsWith(`${entry.path}/`)) {
        throw new ExplorerFileError('invalidDestination');
    }
    const parent = await resolveExplorerDirectory(root, parentPath(entry.path));
    const source = entry.kind === 'file' ? await parent.getFileHandle(entry.name) : await parent.getDirectoryHandle(entry.name);
    const name = await unusedName(destination, entry.name, entry.kind);
    const copy = await copyEntry(parent, source, destination, name, guard);
    try {
        await copy.verify();
    } catch (error) {
        await removeIncompleteCopy(destination, name);
        throw error;
    }
}

export async function moveExplorerEntry(root: FileSystemDirectoryHandle,
    entry: {path: string; name: string; kind: FileSystemHandleKind}, destination: FileSystemDirectoryHandle,
    destinationPath: string, guard: () => void) {
    if (!canMoveExplorerEntry(entry.path, destinationPath)) throw new ExplorerFileError('invalidDestination');
    const parent = await resolveExplorerDirectory(root, parentPath(entry.path));
    guard();
    await relocateEntry(parent, entry, destination, entry.name, guard);
}

async function relocateEntry(sourceParent: FileSystemDirectoryHandle, entry: {name: string; kind: FileSystemHandleKind},
    destination: FileSystemDirectoryHandle, name: string, guard: () => void) {
    validateName(entry.name);
    validateName(name);
    const source = entry.kind === 'file' ? await sourceParent.getFileHandle(entry.name) : await sourceParent.getDirectoryHandle(entry.name);
    const copy = await copyEntry(sourceParent, source, destination, name, guard);
    try {
        await copy.verify();
        guard();
    } catch (error) {
        await removeIncompleteCopy(destination, name);
        throw error;
    }
    try {
        await copy.removeSource();
    } catch {
        // Recursive removal can fail part way. The complete copy is the recovery copy.
        throw new ExplorerFileError('originalKept');
    }
}

export async function deleteExplorerEntry(parent: FileSystemDirectoryHandle, entry: {name: string; kind: FileSystemHandleKind},
    guard: () => void) {
    validateName(entry.name);
    if (entry.kind === 'directory') {
        const check = async (directory: DirectoryEntries): Promise<void> => {
            for await (const child of directory.values()) {
                guard();
                validateName(child.name);
                if (child.kind === 'directory') await check(child as DirectoryEntries);
            }
        };
        await check(await parent.getDirectoryHandle(entry.name) as DirectoryEntries);
    } else {
        await parent.getFileHandle(entry.name);
    }
    guard();
    await parent.removeEntry(entry.name, {recursive: entry.kind === 'directory'});
}
