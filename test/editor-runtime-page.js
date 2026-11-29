// Runs in the minimal editor runtime with the real VM and Blockly.
import {mountProjectFolder} from '../dist/index.js';

const text = value => typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;

globalThis.openFolder = async project => {
    const runtime = await EditorRuntime.start(document.getElementById('workspace'), {locale: 'en'});
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) await root.removeEntry(name, {recursive: true});
    const directory = await root.getDirectoryHandle('Folder', {create: true});
    await directory.getDirectoryHandle('assets', {create: true});
    await directory.getDirectoryHandle('extensions', {create: true});
    const write = async (name, value) => {
        const writable = await (await directory.getFileHandle(name, {create: true})).createWritable();
        await writable.write(text(value));
        await writable.close();
    };
    await write('project.source.json', project);
    await write('embedded-extensions.json', {formatVersion: 1, extensions: []});
    await write('sb3-source.json', {formatVersion: 1, project: 'project.source.json',
        embeddedExtensions: 'embedded-extensions.json', assetsDirectory: 'assets', archiveEntries: ['project.json']});
    return mountFolder(runtime, directory, write);
};

function mountFolder(runtime, directory, write) {
    let loads = 0;
    let applications = 0;
    runtime.vm.runtime.on('PROJECT_LOADED', () => loads++);
    const folder = mountProjectFolder({vm: runtime.vm, document, locale: 'en', host: {
        blockReload: {
            isRunning: runtime.isRunning,
            subscribe: runtime.subscribe,
            onApplied(targets) {applications++; runtime.refreshBlockViews(targets); runtime.markSaved();},
            deserializeBlocks: runtime.deserializeBlocks
        },
        isProjectDirty: runtime.isProjectDirty,
        beforeLoad() {},
        onOpened: runtime.markSaved,
        onSaved: runtime.markSaved
    }});
    globalThis.folder = {runtime, write, loads: () => loads, applications: () => applications,
        workspaceBlocks: () => runtime.workspace.getAllBlocks().map(block => block.type).sort(),
        vmBlocks: () => Object.values(runtime.vm.editingTarget.blocks._blocks).map(block => block.opcode).sort(),
        notice: () => document.querySelector('[data-project-folder-external]'),
        // A folder without the project files at its root.
        async openNotProject() {
            const root = await navigator.storage.getDirectory();
            const notes = await root.getDirectoryHandle('Notes', {create: true});
            await (await notes.getFileHandle('notes.txt', {create: true})).createWritable().then(writable => writable.close());
            return folder.openDirectory(notes, () => true);
        },
        directoryName: () => folder.directory?.name ?? null};
    return folder.openDirectory(directory, () => true);
}

globalThis.openDeviceFolder = async (directory, deliverNotifications) => {
    const runtime = await EditorRuntime.start(document.getElementById('workspace'), {locale: 'en'});
    const {FileSystemObserver: NativeObserver, setInterval: nativeSetInterval} = window;
    const observation = globalThis.deviceObservation = {attached: false, sawProject: false};
    window.FileSystemObserver = class extends NativeObserver {
        constructor(onChange) {
            super((records, observer) => {
                observation.sawProject ||= records.some(record => record.relativePathComponents[0] === 'project.source.json');
                if (deliverNotifications) {
                    onChange(records, observer);
                    onChange(records, observer);
                }
            });
        }
        async observe(handle, options) {
            await super.observe(handle, options);
            observation.attached = true;
        }
    };
    // Replay each notification in the observer case and drop all notifications in the periodic case.
    if (deliverNotifications) window.setInterval = () => 0;
    try {
        return mountFolder(runtime, directory);
    } finally {
        window.FileSystemObserver = NativeObserver;
        window.setInterval = nativeSetInterval;
    }
};
