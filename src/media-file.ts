import {mountMediaEditor} from '@kubohiroya/turbowarp-plus-editor-media-editor';
import type {FileSaveResult} from './file-preview.js';
import {askInDialog} from './ask.js';
import {copyExplorerFile, parentPath, resolveExplorerDirectory, unusedName} from './explorer-files.js';

const messages = {
    en: {
        conflict: 'The file changed outside this tab. Your edits are still here. Reopen the file to load the current version.',
        saveFailed: 'The file could not be saved.',
        close: 'Discard the unsaved edits to this file?', closeTitle: 'Unsaved Edits', closeConfirm: 'Discard'
    },
    ja: {
        conflict: 'ファイルがこのタブの外で変更されました。編集内容はタブに残っています。現在の内容を読むにはファイルを開き直してください。',
        saveFailed: 'ファイルを保存できませんでした。',
        close: 'このファイルの未保存の編集を破棄しますか？', closeTitle: '未保存の編集', closeConfirm: '破棄する'
    }
};

/** Files here are named after their content, and any other file keeps the project from opening. */
const isAsset = (path: string) => /^assets\//u.test(path) || /\/assets\/[\da-f]{32}\.\w+$/u.test(path);

/** Whether the page shows light text, and so has a dark background. */
function isDark(element: HTMLElement) {
    const color = element.ownerDocument.defaultView?.getComputedStyle(element).color.match(/[\d.]+/gu)?.slice(0, 3).map(Number);
    return color?.length === 3 && color.reduce((sum, value) => sum + value) > 3 * 128;
}

type MediaFileOptions = {
    directory: FileSystemDirectoryHandle;
    path: string;
    name: string;
    bytes: Uint8Array<ArrayBuffer>;
    locale: string;
    readHandle(): Promise<FileSystemFileHandle>;
    close(): void;
    onDirtyChange?(): void;
    /** Called after a new file has been added to the folder. */
    onFileAdded?(): void;
};

/** Edits a bitmap, SVG or sound file of the folder. */
export function mountMediaFile(parent: HTMLElement, options: MediaFileOptions) {
    const {directory, path, readHandle} = options;
    const {ownerDocument: document} = parent;
    const message = options.locale.toLowerCase().startsWith('ja') ? messages.ja : messages.en;
    let disposed = false;
    let closing = false;
    let saving = false;
    let copies = false;
    const guard = () => {if (disposed) throw new Error(message.saveFailed);};
    // Where saving writes over a file, and what that file held when last read or written.
    let target = {name: options.name, open: readHandle, bytes: options.bytes};

    const unchanged = async (handle: FileSystemFileHandle) => {
        const file = await handle.getFile();
        if (file.size !== target.bytes.length) return false;
        const current = new Uint8Array(await file.arrayBuffer());
        return current.every((byte, index) => byte === target.bytes[index]);
    };
    const overwrite = async (bytes: Uint8Array<ArrayBuffer>) => {
        let writable: FileSystemWritableFileStream | undefined;
        try {
            const handle = await target.open();
            if (!await unchanged(handle)) return false;
            guard();
            writable = await handle.createWritable({mode: 'exclusive'} as FileSystemCreateWritableOptions);
            await writable.write(bytes);
            const current = await target.open();
            if (!await current.isSameEntry(handle) || !await unchanged(current)) return false;
            guard();
            await writable.close();
            writable = undefined;
            target.bytes = bytes;
            return true;
        } catch (error) {
            if (['NotFoundError', 'TypeMismatchError'].includes((error as DOMException).name)) return false;
            throw error;
        } finally {
            await writable?.abort().catch(() => {});
        }
    };
    const write = async (bytes: Uint8Array<ArrayBuffer>, name: string, copy: boolean) => {
        // Saving again goes on with the copy made the first time.
        if (!copy || copies) {
            if (await overwrite(bytes)) return target.name;
            if (!copy) throw new Error(message.conflict);
        }
        const folder = parentPath(path);
        const destination = await resolveExplorerDirectory(directory, isAsset(path) ? parentPath(folder) : folder);
        const free = await unusedName(destination, name, 'file');
        await copyExplorerFile(destination, new File([bytes], free), guard);
        copies = true;
        options.onFileAdded?.();
        target = {name: free, open: () => destination.getFileHandle(free), bytes};
        return free;
    };

    const editor = mountMediaEditor(parent, {
        name: options.name, bytes: options.bytes, locale: options.locale, dark: isDark(parent), copyOnly: isAsset(path),
        hostSaveShortcut: Boolean(options.onDirtyChange), onDirtyChange: options.onDirtyChange,
        async save({bytes, name, copy}) {
            saving = true;
            try {
                return await write(bytes as Uint8Array<ArrayBuffer>, name, copy);
            } catch (error) {
                throw (error as Error)?.message === message.conflict ? error : new Error(message.saveFailed, {cause: error});
            } finally {
                saving = false;
            }
        }
    });
    const beforeUnload = (event: BeforeUnloadEvent) => {
        if (!editor.isDirty()) return;
        event.preventDefault();
        event.returnValue = '';
    };
    document.defaultView?.addEventListener('beforeunload', beforeUnload);
    return {
        save: editor.save,
        async saveWithResult(): Promise<FileSaveResult> {
            const result = await editor.saveWithResult();
            if (result.status === 'saved') return {status: 'saved', copy: editor.copy};
            if (result.status === 'failed') return result;
            return {status: result.status};
        },
        isDirty: editor.isDirty,
        // Edits that go to a copy are not a newer version of the file at this path.
        readUnsaved: () => editor.copy ? undefined : editor.readUnsaved(),
        requestClose() {
            if (saving || closing) return;
            if (!editor.isDirty()) {options.close(); return;}
            closing = true;
            void askInDialog(document, options.locale, {title: message.closeTitle, message: message.close,
                confirmLabel: message.closeConfirm, destructive: true}).then(discard => {
                if (discard && !disposed && !saving) options.close();
            }, () => {}).finally(() => {closing = false;});
        },
        dispose() {
            disposed = true;
            document.defaultView?.removeEventListener('beforeunload', beforeUnload);
            editor.dispose();
        }
    };
}
