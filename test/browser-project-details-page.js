import {chooseBrowserProject, openBrowserProjects} from '../dist/index.js';

globalThis.openDetails = async ({pending = false, checkedAt = Date.parse('2026-11-29T08:00:00Z'), ahead = 2} = {}) => {
    const projects = openBrowserProjects(window);
    const repository = await projects.create('Saved project');
    const plain = await projects.create('Plain folder');
    const broken = await projects.create('Unavailable repository');
    globalThis.choice = 'pending';
    void chooseBrowserProject({document, projects, locale: 'ja', purpose: 'open',
        async describeRepository(root) {
            if (root.name === plain.id) return null;
            if (root.name === broken.id) throw new Error('Fixture failure');
            if (pending) await new Promise(resolve => {globalThis.finishDetails = resolve;});
            return {name: 'turbowarp-tmp-20261129', url: 'https://github.com/kubohiroya/turbowarp-tmp-20261129',
                branch: 'main', upstream: 'origin/main', ahead, behind: 1, checkedAt};
        }}).then(result => {globalThis.choice = result?.project.title ?? null;});
    return {repository: repository.id, plain: plain.id, broken: broken.id};
};

globalThis.openCreateWithQuotaFailure = () => {
    const projects = openBrowserProjects(window);
    const prototype = FileSystemFileHandle.prototype;
    const createWritable = prototype.createWritable;
    prototype.createWritable = async function (...args) {
        const stream = await createWritable.apply(this, args);
        if (this.name.endsWith('.json')) {
            prototype.createWritable = createWritable;
            stream.write = async () => {throw new DOMException('Fixture storage limit', 'QuotaExceededError');};
        }
        return stream;
    };
    void chooseBrowserProject({document, projects, locale: 'ja', purpose: 'create', title: 'Quota fixture'});
};

globalThis.storageEntries = async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('turbowarp-plus');
    return Object.fromEntries(await Promise.all(['projects', 'project-info'].map(async path =>
        [path, Array.from(await Array.fromAsync((await root.getDirectoryHandle(path)).keys())).sort()])));
};
