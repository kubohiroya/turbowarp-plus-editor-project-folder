import {isQuotaExceeded} from './browser-projects.js';
import type {BrowserProject, BrowserProjects} from './browser-projects.js';
import {zipDirectory} from './zip.js';

const messages = {
    en: {
        openTitle: 'Project Folders in This Browser', createTitle: 'New Project Folder in This Browser',
        note: 'These folders are stored only in this browser. The browser may delete them when you clear site data or ' +
            'do not use this site for a while. Export a ZIP or push to GitHub to keep a copy.',
        usage: (used: string, quota: string) => `Using ${used} of ${quota}.`,
        persisted: 'The browser keeps this storage until you clear it.',
        empty: 'No project folders are stored in this browser yet.',
        name: 'Name', create: 'Create', open: 'Open', exportZip: 'Export ZIP', remove: 'Delete…', close: 'Close',
        updated: (date: string) => `Updated ${date}`,
        confirmRemove: (title: string) => `Delete “${title}” from this browser? This cannot be undone.`,
        unsent: 'Some local commits are missing from the last fetched GitHub history.',
        protectCommits: 'Export a ZIP, or open the project to check what needs to be sent.',
        unconfirmed: 'GitHub sync status could not be confirmed.',
        beforeDelete: 'To keep a copy, save any open edits and export a ZIP first.',
        quota: 'Browser storage is full. Export a copy of any folders you want to keep before freeing up space, then try again.',
        failed: 'The browser storage could not be used.'
    },
    ja: {
        openTitle: 'ブラウザー内の作品フォルダ', createTitle: '新しい作品フォルダをブラウザー内に作る',
        note: 'この作品フォルダは、このブラウザーの中にだけ保存されます。サイトのデータを消したときや、しばらくこのサイトを' +
            '使わなかったときに、ブラウザーが消すことがあります。ZIP で書き出すか、GitHub に送って残してください。',
        usage: (used: string, quota: string) => `${quota} のうち ${used} を使っています。`,
        persisted: 'このブラウザーは、データを消すまでこの保存領域を残します。',
        empty: 'このブラウザーには、まだ作品フォルダがありません。',
        name: '名前', create: '作成', open: '開く', exportZip: 'ZIP で書き出す', remove: '削除…', close: '閉じる',
        updated: (date: string) => `更新: ${date}`,
        confirmRemove: (title: string) => `「${title}」をこのブラウザーから削除しますか？元に戻せません。`,
        unsent: '最後に取得した GitHub の履歴に含まれないローカルコミットがあります。',
        protectCommits: 'ZIP で残すか、作品を開いて送信が必要か確認してください。',
        unconfirmed: 'GitHub への反映状況は未確認です。',
        beforeDelete: '残したい場合は、編集中の変更を保存してから ZIP で書き出してください。',
        quota: 'ブラウザーの保存容量が足りません。残したいフォルダは書き出してから空き容量を確保し、もう一度お試しください。',
        failed: 'ブラウザーの保存領域を使えませんでした。'
    }
};

const closeIcon = 'M4 4l8 8M12 4l-8 8';
const actionIcons = {
    open: 'M1.5 12.5V3.5h5l2 2h6v2M1.5 12.5l2-5h11l-2 5Z',
    exportZip: 'M8 1.5v9m-3-3 3 3 3-3M2 10.5v4h12v-4',
    remove: 'M2 4h12M6 4V2h4v2M3.5 4l1 10h7l1-10M6.5 6.5v5M9.5 6.5v5'
};

function actionIcon(document: Document, name: keyof typeof actionIcons) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({viewBox: '0 0 16 16', width: '16', height: '16',
        fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round',
        'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'})) svg.setAttribute(key, value);
    svg.style.flexShrink = '0';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', actionIcons[name]);
    svg.append(path);
    return svg;
}

function formatBytes(value: number, locale: string) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = value;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit++;
    }
    return `${new Intl.NumberFormat(locale, {maximumFractionDigits: unit ? 1 : 0}).format(size)} ${units[unit]}`;
}

/** A file name for the exported ZIP that every OS accepts. */
export function zipFileName(title: string) {
    const name = title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/gu, '_').replace(/^[.\s]+|[.\s]+$/gu, '').slice(0, 120);
    return `${name || 'project'}.zip`;
}

/** Saves the stored folder of `project` as a ZIP through the browser's download. */
export async function exportBrowserProject(document: Document, projects: BrowserProjects, project: BrowserProject) {
    const root = await projects.root(project.id);
    if (!root) throw new DOMException('The project folder was deleted', 'NotFoundError');
    const blob = await projects.exclusive(project.id, () => zipDirectory(root));
    const view = document.defaultView!;
    const url = view.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = zipFileName(project.title);
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    // Give the download time to start before the URL goes away.
    view.setTimeout(() => view.URL.revokeObjectURL(url), 60_000);
}

export type BrowserProjectChoice = {project: BrowserProject; directory: FileSystemDirectoryHandle};

export interface BrowserProjectRepositoryInfo {
    name?: string;
    url?: string;
    branch?: string;
    upstream?: string;
    ahead?: number;
    behind?: number;
    countsLimited?: boolean;
    /** Time of the successful remote confirmation that produced the compared refs, in milliseconds. */
    checkedAt?: number;
}
export type DescribeBrowserRepository = (root: FileSystemDirectoryHandle) => Promise<BrowserProjectRepositoryInfo | null>;

/**
 * Shows the project folders kept in this browser. With `purpose: 'open'` the user picks one; with `'create'` the user
 * names a new empty one. Resolves with the chosen stored folder, or `null` when the dialog closes without one.
 */
export function chooseBrowserProject({document, projects, locale = 'en', purpose, title = '', describeRepository}: {
    document: Document; projects: BrowserProjects; locale?: string; purpose: 'open' | 'create'; title?: string;
    describeRepository?: DescribeBrowserRepository;
}): Promise<BrowserProjectChoice | null> {
    const message = locale.startsWith('ja') ? messages.ja : messages.en;
    const view = document.defaultView!;
    const dialog = document.createElement('dialog');
    dialog.dataset.browserProjects = purpose;
    dialog.setAttribute('aria-labelledby', 'tw-plus-browser-projects-title');
    Object.assign(dialog.style, {
        width: 'min(34rem, calc(100vw - 2rem))', maxHeight: 'calc(100vh - 4rem)', padding: '1rem 1.25rem',
        background: 'Canvas', color: 'CanvasText', border: '1px solid GrayText', borderRadius: '0.5rem',
        fontFamily: 'inherit', fontSize: '0.875rem', boxSizing: 'border-box'
    });
    const header = document.createElement('header');
    Object.assign(header.style, {display: 'flex', alignItems: 'center', gap: '0.5rem', marginBlockEnd: '0.5rem'});
    const heading = document.createElement('h2');
    heading.id = 'tw-plus-browser-projects-title';
    heading.textContent = purpose === 'open' ? message.openTitle : message.createTitle;
    Object.assign(heading.style, {flex: '1', margin: '0', fontSize: '1rem'});
    const close = document.createElement('button');
    close.type = 'button';
    close.dataset.browserProjectsClose = '';
    close.title = message.close;
    close.setAttribute('aria-label', message.close);
    Object.assign(close.style, {display: 'grid', placeItems: 'center', width: '2rem', height: '2rem', padding: '0',
        background: 'transparent', color: 'inherit', border: '0', borderRadius: '0.25rem', cursor: 'pointer'});
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', closeIcon);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    svg.append(path);
    close.append(svg);
    header.append(heading, close);
    const note = document.createElement('p');
    note.textContent = message.note;
    Object.assign(note.style, {margin: '0 0 0.25rem'});
    const usage = document.createElement('p');
    usage.dataset.browserProjectsUsage = '';
    Object.assign(usage.style, {margin: '0 0 0.75rem', color: 'GrayText'});
    const status = document.createElement('p');
    status.setAttribute('role', 'alert');
    status.hidden = true;
    Object.assign(status.style, {margin: '0 0 0.75rem'});
    dialog.append(header, note, usage, status);

    let settled = false;
    let resolveChoice: (choice: BrowserProjectChoice | null) => void;
    const result = new Promise<BrowserProjectChoice | null>(resolve => {resolveChoice = resolve;});
    const finish = (choice: BrowserProjectChoice | null) => {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolveChoice(choice);
    };
    const fail = (error: unknown) => {
        status.hidden = false;
        status.textContent = isQuotaExceeded(error) ? message.quota : message.failed + (error instanceof Error && error.message ? ` (${error.message})` : '');
    };
    let busy = false;
    const run = async (action: () => Promise<void>) => {
        if (busy) return;
        busy = true;
        status.hidden = true;
        dialog.setAttribute('aria-busy', 'true');
        try {
            await action();
        } catch (error) {
            fail(error);
        } finally {
            busy = false;
            dialog.removeAttribute('aria-busy');
        }
    };
    close.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        finish(null);
    });
    dialog.addEventListener('close', () => finish(null));

    if (purpose === 'create') {
        const form = document.createElement('form');
        Object.assign(form.style, {display: 'flex', gap: '0.5rem', alignItems: 'end'});
        const label = document.createElement('label');
        Object.assign(label.style, {display: 'grid', gap: '0.25rem', flex: '1'});
        const caption = document.createElement('span');
        caption.textContent = message.name;
        const input = document.createElement('input');
        input.name = 'title';
        input.required = true;
        input.maxLength = 200;
        input.value = title;
        input.autocomplete = 'off';
        label.append(caption, input);
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.textContent = message.create;
        form.append(label, submit);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const name = input.value.trim();
            if (!name) return;
            void run(async () => {
                const created = await projects.create(name);
                finish({project: {id: created.id, title: created.title, projectPath: created.projectPath,
                    createdAt: created.createdAt, updatedAt: created.updatedAt}, directory: created.directory});
            });
        });
        dialog.append(form);
    } else {
        const list = document.createElement('ul');
        list.dataset.browserProjectsList = '';
        Object.assign(list.style, {listStyle: 'none', margin: '0', padding: '0', display: 'grid', gap: '0.5rem',
            overflowY: 'auto', maxHeight: '50vh', overscrollBehavior: 'contain'});
        const dateFormat = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short'});
        let generation = 0;
        const render = async () => {
            const current = ++generation;
            const stored = await projects.list();
            if (settled || current !== generation) return;
            const pending: {project: BrowserProject; item: HTMLElement; details: HTMLElement}[] = [];
            const repositories = new Map<string, BrowserProjectRepositoryInfo | null>();
            list.replaceChildren();
            if (!stored.length) {
                const empty = document.createElement('li');
                empty.textContent = message.empty;
                empty.style.color = 'GrayText';
                list.append(empty);
            }
            for (const project of stored) {
                const item = document.createElement('li');
                item.dataset.browserProject = project.id;
                Object.assign(item.style, {minWidth: '0', border: '1px solid GrayText', borderRadius: '0.375rem'});
                const accordion = document.createElement('details');
                const summary = document.createElement('summary');
                Object.assign(summary.style, {padding: '0.65rem 0.5rem', cursor: 'pointer', overflowWrap: 'anywhere'});
                const folderIcon = document.createElement('span');
                folderIcon.setAttribute('aria-hidden', 'true');
                folderIcon.textContent = '📁';
                folderIcon.style.marginInlineEnd = '0.375rem';
                const content = document.createElement('div');
                Object.assign(content.style, {display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 32px',
                    alignItems: 'center', gap: '0.75rem', padding: '0 0.5rem 0.5rem'});
                const text = document.createElement('div');
                text.style.minWidth = '0';
                const name = document.createElement('strong');
                name.textContent = project.title;
                name.style.overflowWrap = 'anywhere';
                const updated = document.createElement('time');
                updated.dateTime = new Date(project.updatedAt).toISOString();
                updated.textContent = message.updated(dateFormat.format(project.updatedAt));
                Object.assign(updated.style, {color: 'GrayText', fontSize: '0.75rem', whiteSpace: 'nowrap'});
                summary.append(folderIcon, name);
                text.append(updated);
                if (describeRepository) {
                    const details = document.createElement('div');
                    details.dataset.browserProjectRepository = '';
                    details.textContent = locale.startsWith('ja') ? 'Git の情報を確認中…' : 'Reading Git information…';
                    Object.assign(details.style, {fontSize: '0.8rem', overflowWrap: 'anywhere', marginBlockStart: '4px'});
                    text.append(details);
                    pending.push({project, item, details});
                }
                const button = (label: string, icon: keyof typeof actionIcons, action: () => Promise<void>) => {
                    const element = document.createElement('button');
                    element.type = 'button';
                    element.setAttribute('aria-label', label);
                    element.title = label;
                    element.dataset.browserProjectAction = icon;
                    Object.assign(element.style, {display: 'inline-grid', placeItems: 'center',
                        width: '32px', height: '32px', padding: '0', boxSizing: 'border-box'});
                    element.append(actionIcon(document, icon));
                    element.addEventListener('click', () => void run(action));
                    return element;
                };
                const actions = document.createElement('div');
                actions.setAttribute('role', 'group');
                actions.setAttribute('aria-label', project.title);
                Object.assign(actions.style, {display: 'flex', flexDirection: 'column', gap: '4px'});
                actions.append(
                    // The project is at the root of the stored folder, as on the device. A folder kept by an earlier
                    // version, with its project in project/, moves it there first.
                    button(message.open, 'open', async () => {
                        await projects.moveProjectToRoot(project.id);
                        const directory = await projects.root(project.id);
                        if (!directory) return render();
                        finish({project, directory});
                    }),
                    button(message.exportZip, 'exportZip', () => exportBrowserProject(document, projects, project)),
                    button(message.remove, 'remove', async () => {
                        const repository = repositories.get(project.id);
                        const warning = (repository?.ahead ?? 0) > 0 ? message.unsent :
                            describeRepository && repository !== null && repository?.ahead === undefined ? message.unconfirmed : '';
                        const confirmation = [message.confirmRemove(project.title), warning, message.beforeDelete].filter(Boolean).join('\n\n');
                        if (!view.confirm(confirmation)) return;
                        await projects.remove(project.id);
                        await render();
                        await showUsage();
                    }));
                content.append(text, actions);
                accordion.append(summary, content);
                item.append(accordion);
                list.append(item);
            }
            let next = 0;
            const loadDetails = async () => {
                while (!settled && current === generation && next < pending.length) {
                    const {project, item, details} = pending[next++];
                    try {
                        const root = await projects.root(project.id);
                        const info = root && await describeRepository!(root);
                        if (settled || current !== generation || !item.isConnected) continue;
                        repositories.set(project.id, info);
                        if (!info) {details.remove(); continue;}
                        details.replaceChildren();
                        const identity = document.createElement('div');
                        identity.textContent = (locale.startsWith('ja') ? 'リポジトリ: ' : 'Repository: ') + (info.name ?? 'Local Git');
                        details.append(identity);
                        if (info.url) {
                            const url = URL.parse(info.url);
                            if (url?.protocol === 'https:' && !url.username && !url.password) {
                                const link = document.createElement('a');
                                link.textContent = url.href;
                                link.href = url.href;
                                link.target = '_blank';
                                link.rel = 'noopener noreferrer';
                                link.style.display = 'block';
                                details.append(link);
                            }
                        }
                        const comparison = document.createElement('div');
                        const count = (value: number) => `${value}${info.countsLimited && value >= 1000 ? '+' : ''}`;
                        const relation = info.upstream && info.ahead !== undefined && info.behind !== undefined ?
                            `${info.upstream}: ahead ${count(info.ahead)} / behind ${count(info.behind)}` :
                            locale.startsWith('ja') ? '追跡ブランチとの比較情報なし' : 'Upstream comparison unavailable';
                        comparison.textContent = `${info.branch ?? 'Detached HEAD'} · ${relation}`;
                        details.append(comparison);
                        const note = document.createElement('div');
                        note.dataset.browserProjectChecked = '';
                        note.title = locale.startsWith('ja') ? '比較に使うリモート情報を最後に確認した日時' :
                            'When the compared remote refs were last confirmed';
                        const checked = typeof info.checkedAt === 'number' && new Date(info.checkedAt);
                        const known = checked && Number.isFinite(checked.getTime());
                        note.textContent = (locale.startsWith('ja') ? '最終確認：' : 'Last checked: ') +
                            (known ? dateFormat.format(checked) : locale.startsWith('ja') ? '未確認' : 'Not checked');
                        note.style.color = 'GrayText';
                        details.append(note);
                        if ((info.ahead ?? 0) > 0) {
                            const warning = document.createElement('p');
                            warning.textContent = message.unsent + ' ' + message.protectCommits;
                            warning.style.marginBlock = '0.4rem 0';
                            details.append(warning);
                        }
                    } catch {
                        if (!settled && current === generation && item.isConnected) {
                            details.textContent = locale.startsWith('ja') ? 'Git の情報を読み込めませんでした。' :
                                'Git information could not be read.';
                        }
                    }
                }
            };
            for (let worker = 0; worker < Math.min(3, pending.length); worker++) void loadDetails();
        };
        dialog.append(list);
        void run(render);
    }
    const showUsage = async () => {
        const state = await projects.storage().catch(() => null);
        if (!state) return;
        const parts = [];
        if (state.usage !== undefined && state.quota) parts.push(message.usage(formatBytes(state.usage, locale), formatBytes(state.quota, locale)));
        if (state.persisted) parts.push(message.persisted);
        usage.textContent = parts.join(' ');
        usage.hidden = !parts.length;
    };
    void showUsage();
    document.body.append(dialog);
    dialog.showModal();
    (dialog.querySelector('input') ?? dialog.querySelector('[data-browser-projects-list] button') ?? close as HTMLElement)?.focus();
    return result;
}
