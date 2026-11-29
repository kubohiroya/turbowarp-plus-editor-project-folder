import {chooseBrowserProject, openBrowserProjects} from '../dist/index.js';

globalThis.openDetails = async ({pending = false, checkedAt = Date.parse('2026-11-29T08:00:00Z')} = {}) => {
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
                branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, checkedAt};
        }}).then(result => {globalThis.choice = result?.project.title ?? null;});
    return {repository: repository.id, plain: plain.id, broken: broken.id};
};
