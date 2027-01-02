import {createPlusDialog} from '@kubohiroya/turbowarp-plus-editor-windows/dialog';
import {EditorView} from '@codemirror/view';
import {mountTextFile} from '../src/text-file-editor.ts';

globalThis.createHostDialog = createPlusDialog;
globalThis.mountFile = async ({content, locale = 'ja', path = 'project.source.json', opfs = false, projectFiles, hostEditor}) => {
    globalThis.fileSession?.dispose();
    let saved = content;
    const handle = {
        getFile: async () => new File([saved], 'project.source.json'),
        isSameEntry: async other => other === handle,
        createWritable: async () => {
            let pending;
            return {write: async bytes => {pending = new TextDecoder().decode(bytes);},
                close: async () => {saved = pending;}, abort: async () => {}};
        }
    };
    let actualHandle;
    if (opfs) {
        const directory = await navigator.storage.getDirectory();
        actualHandle = await directory.getFileHandle(path, {create: true});
        const writable = await actualHandle.createWritable();
        await writable.write(content);
        await writable.close();
    }
    globalThis.fileSession = mountTextFile(document.getElementById('root'), {
        path, extension: path.split('.').pop(), content, locale, limit: 4 * 1024 * 1024,
        readHandle: async () => actualHandle ?? handle,
        readBaseline: async () => ({branch: 'main', head: 'abc12345', bytes: new TextEncoder().encode(content)}),
        externalEditor: hostEditor && {
            config: async () => ({available: true, editor: 'VSCode', maxSourceBytes: 4 * 1024 * 1024}),
            open: async input => {globalThis.hostCalls = [['open', input]]; globalThis.hostSource = input.source; return {id: 'b'.repeat(32)};},
            reopen: async id => {hostCalls.push(['reopen', id]);},
            read: async id => {hostCalls.push(['read', id]); return {source: hostSource, revision: 2};},
            close: async id => {hostCalls.push(['close', id]);}
        },
        readProjectText: projectFiles && (async file => {
            if (!Object.hasOwn(projectFiles, file)) throw new DOMException('Missing file', 'NotFoundError');
            return projectFiles[file];
        }),
        close() {globalThis.closedTabs = (globalThis.closedTabs ?? 0) + 1;}
    });
    globalThis.readSaved = async () => actualHandle ? (await actualHandle.getFile()).text() : saved;
    globalThis.writeExternal = async text => {
        if (!actualHandle) {saved = text; return;}
        const writable = await actualHandle.createWritable();
        await writable.write(text);
        await writable.close();
    };
};

globalThis.replaceContent = content => {
    const view = EditorView.findFromDOM(document.querySelector('.twpf-file-edit .cm-editor'));
    view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: content}});
};
