import {createFilePreview} from '../src/file-preview.ts';

const fileAt = async (path, create = false) => {
    const parts = path.split('/');
    const name = parts.pop();
    let directory = await navigator.storage.getDirectory();
    for (const part of parts) directory = await directory.getDirectoryHandle(part, {create});
    return directory.getFileHandle(name, {create});
};
globalThis.writeFile = async (path, content) => {
    const stream = await (await fileAt(path, true)).createWritable();
    await stream.write(content);
    await stream.close();
};
globalThis.readFile = async path => (await fileAt(path)).getFile();
globalThis.listFiles = async (path = '') => {
    let directory = await navigator.storage.getDirectory();
    for (const part of path ? path.split('/') : []) directory = await directory.getDirectoryHandle(part);
    const names = [];
    for await (const handle of directory.values()) if (handle.kind === 'file') names.push(handle.name);
    return names.sort();
};
// Opens a file of the browser's private folder in its tab, as the host does.
globalThis.openPreview = async path => {
    globalThis.preview?.dispose();
    globalThis.closedTabs = 0;
    globalThis.preview = createFilePreview(await navigator.storage.getDirectory(), path, {name: path.split('/').at(-1), path}, 'ja')
        .mount(document.getElementById('root'), () => {globalThis.closedTabs++;}, () => {});
};
