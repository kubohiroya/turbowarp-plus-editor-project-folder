import * as React from 'react';
import {asyncDataLoaderFeature, hotkeysCoreFeature, selectionFeature} from '@headless-tree/core';
import type {ItemInstance} from '@headless-tree/core';
import {useTree} from '@headless-tree/react/react17';
import {FolderError, isObject, manifestFile, projectFile} from './source.js';
import {projectFolderOverwriteWarning} from './create-folder.js';
import {followProjectFolder} from './folder-registry.js';
import {hiddenEntry, readExplorerState, subscribeExplorerState, writeExplorerState} from './explorer-state.js';
import type {ExplorerTreeState} from './explorer-state.js';
import type {ExplorerMutation, FollowedFolder, ProjectFolderLocation} from './folder-registry.js';
import type {Json, Project} from './source.js';
import {canMoveExplorerEntry, copyExplorerDirectory, copyExplorerFile, createExplorerDirectory, deleteExplorerEntry,
    duplicateExplorerEntry, ExplorerFileError,
    explorerNameAvailable, moveExplorerEntry, parentPath, renameExplorerEntry, resolveExplorerDirectory} from './explorer-files.js';
import {actionCss, actionMessages, ExplorerFileDialog, ExplorerMenu} from './explorer-menu.js';
import type {FileAction, MenuAnchor} from './explorer-menu.js';
import {newFile} from './new-file.js';
import type {NewFileKind} from './new-file.js';
import {createFilePreview} from './file-preview.js';
import type {ExternalEditorPort} from './external-file-editor.js';
import type {FilePreviewRequest, ReadFileBaseline} from './file-preview.js';

export type ExplorerMark = 'added' | 'modified' | 'deleted' | 'untracked';
export type ExplorerFileStatus = {
    change?: ExplorerMark;
    staged?: boolean;
    revision?: 'committed' | 'pushed' | 'merged';
};
export type ExplorerEntry = {path: string; name: string; kind: 'file' | 'directory'};
export type ExplorerGit = {
    change(kind: 'stage' | 'unstage', entry: ExplorerEntry, isCurrent: () => boolean): Promise<{done: boolean; error?: string}>;
    refresh(): Promise<void>;
};
export type FollowExplorerGit = (directory: FileSystemDirectoryHandle, update: (git?: ExplorerGit) => void) => () => void;
export type ProjectFolderExplorerProps = {
    /** The folder to show: a project folder or a repository root. */
    directory: FileSystemDirectoryHandle;
    /** 'ja…' shows Japanese text; anything else shows English. */
    locale?: string;
    /** Extra text for an entry, by path relative to `directory`, such as `assets/<md5>.svg`. */
    descriptions?: ReadonlyMap<string, string>;
    /** Git status for an entry, by path relative to `directory`. */
    marks?: ReadonlyMap<string, ExplorerMark>;
    fileStatuses?: ReadonlyMap<string, ExplorerFileStatus>;
    unsavedPaths?: ReadonlySet<string>;
    /** Changes after the folder contents have been saved or reloaded. */
    refreshKey?: number;
    /** Case-insensitive search by file name or relative path. */
    query?: string;
    /** Called when a file is opened with Enter, Space or a click. */
    onOpen?(entry: ExplorerEntry): void;
    /** The tree's accessible name. Defaults to "Project folder". */
    label?: string;
    /** Runs an explorer write in the host's active folder session. Without this, the tree is read-only. */
    mutate?(operation: ExplorerMutation): Promise<void>;
    git?: ExplorerGit;
    isCurrent?(): boolean;
    /**
     * Opens a file in the default app of the operating system, for a host that can, such as a desktop app. The host
     * finds the file's place from `file` and decides which kinds are safe to open. Resolves with false when it did not.
     */
    openInSystem?(file: File, entry: ExplorerEntry): Promise<boolean>;
};

const messages = {
    en: {
        label: 'Project folder', loading: 'Loading…', empty: 'This folder is empty.', noMatches: 'No matching files.',
        results: 'Matching files',
        noFolder: 'Open a folder to show its files here.', open: 'Open Folder…',
        creating: 'Creating project folder…',
        storageIntro: 'Save the current project as a folder containing its project data, costumes, sounds and other files.',
        deviceTitle: 'Save to a folder on this device',
        deviceDescription: 'Choose a folder on your computer. You can view its files in Finder or File Explorer and work with them in VS Code or other apps.',
        deviceNext: 'The button opens a folder picker. Choose an empty folder or create a new one there.',
        deviceCreate: 'Choose a Folder and Save…',
        browserTitle: 'Save in this browser',
        browserDescription: 'Enter a name to create a project folder in this site’s storage, without choosing a folder on your computer. Its files are not directly visible in Finder, File Explorer or other apps.',
        browserRetention: 'The project stays in this browser profile on this device. Clearing site data or automatic browser cleanup may delete it. Keep a copy by exporting an SB3 or ZIP, or saving it to GitHub.',
        browserReopen: 'To continue later, use Open Folder Saved in This Browser… in the File menu.',
        browserCreate: 'Name and Save in This Browser…',
        createFailed: 'Could not create the project folder.',
        unavailable: 'File tabs are unavailable in this editor layout.',
        failed: 'This folder could not be read.', denied: 'Permission to read this folder was not granted.',
        separator: ', ',
        marks: {added: 'New file', modified: 'Saved, not committed', deleted: 'Deleted', untracked: 'Untracked'},
        unsaved: 'Unsaved changes', staged: 'Added to Git index',
        revisions: {committed: 'Committed', pushed: 'Pushed', merged: 'Pull request merged'},
        project: 'Project data', manifest: 'Folder manifest', extensions: 'Embedded extensions',
        palette: 'Block palette settings',
        assetsDirectory: 'Costume and sound files', extensionsDirectory: 'Extension files',
        costume: (sprite: string, name: string) => `${sprite} · costume ${name}`,
        backdrop: (name: string) => `Stage · backdrop ${name}`,
        sound: (sprite: string, name: string) => `${sprite} · sound ${name}`,
        stageSound: (name: string) => `Stage · sound ${name}`
    },
    ja: {
        label: '作品フォルダ', loading: '読み込んでいます…', empty: 'このフォルダは空です。', noMatches: '該当するファイルはありません。',
        results: '検索結果',
        noFolder: 'フォルダを開くと、ここにファイルを表示します。', open: 'フォルダを開く…',
        creating: 'プロジェクトフォルダを作成しています…',
        storageIntro: '編集中の作品を、作品データ・コスチューム・音などのファイルをまとめたプロジェクトフォルダとして保存します。',
        deviceTitle: '端末のフォルダに保存',
        deviceDescription: 'パソコン上のフォルダを選んで保存します。Finder やエクスプローラーでファイルを確認でき、VS Code などの外部アプリでも扱えます。',
        deviceNext: 'ボタンを押すとフォルダ選択画面が開きます。空のフォルダを選ぶか、その画面で新しいフォルダを作成してください。',
        deviceCreate: 'フォルダを選んで保存…',
        browserTitle: 'このブラウザー内に保存',
        browserDescription: '名前を入力すると、このサイト専用の保存領域にプロジェクトフォルダを作成します。パソコン上のフォルダを選ぶ必要はありません。Finder やエクスプローラー、外部アプリからファイルを直接見ることはできません。',
        browserRetention: '保存した作品は、この端末のこのブラウザーのプロファイル内に残ります。サイトデータの削除やブラウザーの自動整理で消える場合があります。SB3・ZIP の書き出しや GitHub への保存で、別の場所にも作品を残してください。',
        browserReopen: '次回は「ファイル」メニューの「ブラウザーに保存したフォルダを開く…」から開けます。',
        browserCreate: '名前を付けてブラウザー内に保存…',
        createFailed: 'プロジェクトフォルダを作成できませんでした。',
        unavailable: 'このエディターのレイアウトではファイルをタブで開けません。',
        failed: 'このフォルダを読み込めません。', denied: 'このフォルダを読む許可がありません。',
        separator: '、',
        marks: {added: '新しいファイル', modified: '保存済・未コミットの変更', deleted: '削除', untracked: '未追跡'},
        unsaved: '未保存の変更あり', staged: 'Git のインデックスに追加済み',
        revisions: {committed: 'コミット済み', pushed: 'プッシュ済み', merged: 'PR マージ済み'},
        project: '作品データ', manifest: '作品フォルダの目録', extensions: '埋め込み拡張の一覧',
        palette: 'ブロックパレットの設定',
        assetsDirectory: 'コスチュームと音のファイル', extensionsDirectory: '拡張のファイル',
        costume: (sprite: string, name: string) => `${sprite} のコスチューム ${name}`,
        backdrop: (name: string) => `ステージの背景 ${name}`,
        sound: (sprite: string, name: string) => `${sprite} の音 ${name}`,
        stageSound: (name: string) => `ステージの音 ${name}`
    }
};
const messagesFor = (locale = 'en') => locale.toLowerCase().startsWith('ja') ? messages.ja : messages.en;

/**
 * Describes the files of a project folder for `ProjectFolderExplorer`'s `descriptions`: the project, manifest and
 * extension files, and each asset file with the costumes and sounds that use it. `folder` is the project folder's
 * path inside the explorer's root ('' when the root is the project folder). Malformed entries are skipped.
 */
export function describeProjectFolder(project: Project, locale?: string, {manifest, folder = ''}: {
    manifest?: Json; folder?: string;
} = {}): Map<string, string> {
    const message = messagesFor(locale);
    const prefix = folder.replace(/^\/+|\/+$/gu, '');
    const at = (name: string) => prefix ? `${prefix}/${name}` : name;
    const assetsDirectory = isObject(manifest) && typeof manifest.assetsDirectory === 'string' && manifest.assetsDirectory ?
        manifest.assetsDirectory.replace(/^\/+|\/+$/gu, '') : 'assets';
    const extensions = isObject(manifest) && typeof manifest.embeddedExtensions === 'string' ?
        manifest.embeddedExtensions : 'embedded-extensions.json';
    const descriptions = new Map<string, string>([
        [at(projectFile), message.project],
        [at(manifestFile), message.manifest],
        [at(extensions), message.extensions],
        [at(assetsDirectory), message.assetsDirectory],
        [at('extensions'), message.extensionsDirectory]
    ]);
    // Only a format 2 folder names its block palette settings.
    if (isObject(manifest) && typeof manifest.blockPalette === 'string') descriptions.set(at(manifest.blockPalette), message.palette);
    const users = new Map<string, string[]>();
    for (const target of Array.isArray(project.targets) ? project.targets : []) {
        if (!isObject(target)) continue;
        const sprite = typeof target.name === 'string' ? target.name : '';
        for (const kind of ['costumes', 'sounds'] as const) {
            const entries = target[kind];
            if (!Array.isArray(entries)) continue;
            for (const entry of entries) {
                if (!isObject(entry) || typeof entry.assetId !== 'string' || typeof entry.dataFormat !== 'string') continue;
                const file = typeof entry.md5ext === 'string' ? entry.md5ext : `${entry.assetId}.${entry.dataFormat}`;
                const name = typeof entry.name === 'string' ? entry.name : '';
                const text = kind === 'costumes' ?
                    (target.isStage ? message.backdrop(name) : message.costume(sprite, name)) :
                    (target.isStage ? message.stageSound(name) : message.sound(sprite, name));
                const path = at(`${assetsDirectory}/${file}`);
                const list = users.get(path) ?? [];
                if (!list.includes(text)) list.push(text);
                users.set(path, list);
            }
        }
    }
    for (const [path, list] of users) descriptions.set(path, list.join(message.separator));
    return descriptions;
}

type ExplorerNode = {name: string; path: string; kind: 'file' | 'directory' | 'error'; deleted?: boolean; message?: string};
type Message = typeof messages.en;
const rootId = '/';
// '\0' cannot appear in a file name, so the error row never collides with a real entry.
const errorId = (parent: string) => `${parent}\0error`;
type IterableDirectory = FileSystemDirectoryHandle & {values(): AsyncIterable<FileSystemHandle>};

const failure = (error: unknown, message: Message) =>
    error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError') ?
        message.denied : message.failed;

const prefix = 'twpf-explorer';
const entryDragType = 'application/x-twpf-explorer-entry';
// Colors come from the host's text color, so the tree follows light and dark themes.
const css = `.${prefix}{font:inherit;color:inherit}
.${prefix}-item{display:grid;grid-template-columns:1em 20px minmax(0,1fr);align-items:center;gap:.2em .4em;
width:100%;box-sizing:border-box;margin:0;border:0;border-radius:3px;
padding-block:.15em;padding-inline-end:.4em;background:none;color:inherit;font:inherit;text-align:start;cursor:pointer;white-space:nowrap}
.${prefix}-search-result{display:block;width:100%;text-align:start;color:inherit;font:inherit;background:transparent;
border:0;border-radius:3px;padding:.35em .5em;overflow-wrap:anywhere;cursor:pointer}
.${prefix}-search-result:hover{background:rgba(128,128,128,.12)}
.${prefix}-search-result:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
.${prefix}-item:hover{background:rgba(128,128,128,.12)}
.${prefix}-item[aria-selected="true"]{background:rgba(128,128,128,.24)}
.${prefix}-item:focus-visible{outline:2px solid currentColor;outline-offset:-2px}
.${prefix}-caret{display:inline-block;width:1em;flex:none;text-align:center}
.${prefix}-icon{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:none}
.${prefix}-icon img{width:20px;height:20px;object-fit:contain;border-radius:2px;
background:repeating-conic-gradient(rgba(128,128,128,.22) 0 25%,transparent 0 50%) 0 0/8px 8px}
.${prefix}-icon img[hidden]{display:none}
.${prefix}-label{grid-column:3;display:flex;align-items:center;gap:.4em;min-width:0}
.${prefix}-filename{display:inline-flex;min-width:0}
.${prefix}-name{overflow:hidden;text-overflow:ellipsis}
.${prefix}-marker{flex:none;white-space:pre}
.${prefix}-item[data-staged] .${prefix}-name, .${prefix}-search-result[data-staged] .${prefix}-name,
.${prefix}-name[data-git-change="modified"], .${prefix}-name[data-git-change="added"]{font-weight:700}
.${prefix}-name[data-revision="committed"]{color:#174b9d;color:light-dark(#174b9d,#91c1ff)}
.${prefix}-name[data-revision="pushed"]{color:#67369a;color:light-dark(#67369a,#dfafff)}
.${prefix}-name[data-revision="merged"]{color:#17603e;color:light-dark(#17603e,#85e3ad)}
.${prefix}-name[data-git-change="deleted"]{text-decoration:line-through}
.${prefix}-item[aria-disabled="true"], .${prefix}-search-result:disabled{cursor:default}
.${prefix}-description{grid-column:3;min-width:0;padding:.2em .4em;border-radius:3px;background:rgba(128,128,128,.12);
color:inherit;color:color-mix(in srgb,currentColor 78%,transparent);font-size:.75em;line-height:1.4;
white-space:normal;overflow-wrap:anywhere}
.${prefix}-status{opacity:.7;font-style:italic;padding-block:.15em}
.${prefix}-empty{padding:.75em;line-height:1.6;overflow-wrap:anywhere}
.${prefix}-empty p{margin:0 0 .6em}
.${prefix}-storage{padding-block:.8em;border-block-start:1px solid color-mix(in srgb,currentColor 25%,transparent)}
.${prefix}-storage h3{margin:0 0 .5em;font-size:1em}
.${prefix}-empty button{color:inherit;background:transparent;border:1px solid currentColor;border-radius:4px;padding:.4em .7em;font:inherit;cursor:pointer;white-space:normal;max-width:100%}
.${prefix}-storage button{display:inline-flex;align-items:center;gap:.45em;text-align:start;
border-radius:.65rem;padding:.55em .9em;background:var(--looks-secondary,#855cd6);
border-color:var(--looks-secondary,#855cd6);color:#fff;font-weight:600;line-height:1.4}
.${prefix}-storage button:hover:not(:disabled){background:color-mix(in srgb,var(--looks-secondary,#855cd6) 88%,#000)}
.${prefix}-storage button:focus-visible{outline:2px solid var(--looks-secondary,#855cd6);outline-offset:3px}
.${prefix}-storage button svg{flex:none}
.${prefix}-empty button:disabled{opacity:.6;cursor:wait}`;

const indent = (level: number) => ({paddingInlineStart: `${0.25 + level * 1.1}em`});

type IconKind = 'folder' | 'folder-open' | 'project' | 'json' | 'image' | 'sound' | 'code' | 'text' | 'file';
const page = 'M3.5 1.5h6l3 3v10h-9z';
const corner = 'M9.5 1.5v3h3';
// 16px outlines drawn with currentColor, so they follow the host's text color.
const icons: Record<IconKind, string[]> = {
    'folder': ['M1.5 3.5h4l1.5 1.5h7.5v8h-13z'],
    'folder-open': ['M1.5 13V3.5h4l1.5 1.5h6v2', 'M1.5 13l2-6h11l-2 6z'],
    'project': ['M8 1.5l6 3v7l-6 3-6-3v-7z', 'M2 4.5l6 3 6-3', 'M8 7.5v7'],
    'json': [page, corner, 'M7 7c-1 0-1 .6-1 1.4s-.3 1.1-.8 1.1c.5 0 .8.4.8 1.1S6 12 7 12',
        'M9 7c1 0 1 .6 1 1.4s.3 1.1.8 1.1c-.5 0-.8.4-.8 1.1S10 12 9 12'],
    'image': ['M1.5 2.5h13v11h-13z', 'M1.5 11l4-4 3 3 2-2 4 4', 'M12.2 5.5a1.2 1.2 0 1 1-2.4 0a1.2 1.2 0 1 1 2.4 0'],
    'sound': ['M2 6h3l3.5-3v10L5 10H2z', 'M10.5 5.5a3.5 3.5 0 0 1 0 5', 'M12.5 3.5a6.5 6.5 0 0 1 0 9'],
    'code': ['M5.5 4.5L2 8l3.5 3.5', 'M10.5 4.5L14 8l-3.5 3.5', 'M9 3l-2 10'],
    'text': [page, corner, 'M5.5 7.5h5M5.5 9.5h5M5.5 11.5h3'],
    'file': [page, corner]
};
const storageIcons: Record<ProjectFolderLocation, string[]> = {
    device: icons.folder,
    browser: ['M2.5 2.5h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z',
        'M1.5 5.5h13', 'M3.5 4h.1M5.5 4h.1']
};
const extensionIcons: Record<string, IconKind> = {
    json: 'json', svg: 'image', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', bmp: 'image', webp: 'image',
    wav: 'sound', mp3: 'sound', ogg: 'sound', js: 'code', mjs: 'code', ts: 'code', md: 'text', txt: 'text'
};
const iconFor = (name: string): IconKind => name === projectFile || name === manifestFile ? 'project' :
    extensionIcons[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'file';
// Larger images are left as icons: decoding them for a 20px preview costs more than it shows.
const thumbnailLimit = 2 * 1024 * 1024;
type Thumbnail = 'waiting' | 'loading' | 'loaded' | 'skipped' | 'failed';

function Icon({kind, path, readFile}: {kind: IconKind; path: string; readFile?: (path: string) => Promise<File>}) {
    const ref = React.useRef<HTMLSpanElement>(null);
    const [state, setState] = React.useState<Thumbnail>('waiting');
    const [url, setUrl] = React.useState<string>();
    // A row keeps its path for its lifetime (rows are keyed by path, and a new directory remounts the tree).
    React.useEffect(() => {
        if (!readFile) return undefined;
        let live = true;
        let created: string | undefined;
        const load = async () => {
            setState('loading');
            try {
                const file = await readFile(path);
                if (!live) return;
                if (file.size > thumbnailLimit) return setState('skipped');
                created = URL.createObjectURL(file);
                setUrl(created);
            } catch {
                if (live) setState('failed');
            }
        };
        // Only rows that are shown read their file, so a large assets folder does not read every image at once.
        let observer: IntersectionObserver | undefined;
        if (typeof IntersectionObserver === 'function' && ref.current) {
            observer = new IntersectionObserver(entries => {
                if (!entries.some(entry => entry.isIntersecting)) return;
                observer?.disconnect();
                void load();
            });
            observer.observe(ref.current);
        } else {
            void load();
        }
        return () => {
            live = false;
            observer?.disconnect();
            if (created) URL.revokeObjectURL(created);
        };
    }, [path]);
    return (
        <span ref={ref} className={`${prefix}-icon`} aria-hidden="true" data-icon={kind}
            data-thumbnail={readFile ? state : undefined}>
            {state === 'loaded' ? null : (
                <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.2"
                    strokeLinecap="round" strokeLinejoin="round" focusable="false">
                    {icons[kind].map(d => <path key={d} d={d} />)}
                </svg>
            )}
            {/* An <img> never runs an SVG's scripts, unlike markup inserted into the page. */}
            {url && state !== 'failed' ? (
                <img src={url} alt="" decoding="async" hidden={state !== 'loaded'}
                    onLoad={() => setState('loaded')} onError={() => setState('failed')} />
            ) : null}
        </span>
    );
}

function FileStatusMarkers({unsaved, change}: {unsaved?: boolean; change?: ExplorerMark}) {
    return <>
        {unsaved && <span className={`${prefix}-marker`} data-tw-plus-unsaved-marker aria-hidden="true">{' *'}</span>}
        {change === 'untracked' && <span className={`${prefix}-marker`} aria-hidden="true">{' ✨'}</span>}
    </>;
}

function fileStatusLabels(message: ReturnType<typeof messagesFor>, unsaved: boolean | undefined,
    status: ExplorerFileStatus | undefined, change: ExplorerMark | undefined) {
    return [unsaved && message.unsaved, status?.staged && message.staged,
        status?.revision && message.revisions[status.revision], change && message.marks[change]];
}

function deletedPaths(fileStatuses: ProjectFolderExplorerProps['fileStatuses'], marks: ProjectFolderExplorerProps['marks']) {
    const paths = new Set<string>();
    for (const [path, mark] of marks ?? []) if (mark === 'deleted') paths.add(path);
    for (const [path, status] of fileStatuses ?? []) {
        if (status.change === 'deleted') paths.add(path);
        else paths.delete(path);
    }
    return paths;
}

function deletedChildren(paths: ReadonlySet<string>) {
    const folders = new Map<string, Map<string, ExplorerNode>>();
    for (const path of paths) {
        const parts = path.split('/');
        let parent = rootId;
        for (const [index, name] of parts.entries()) {
            const child = parent === rootId ? name : parent + '/' + name;
            const kind = index === parts.length - 1 ? 'file' : 'directory';
            let children = folders.get(parent);
            if (!children) folders.set(parent, children = new Map());
            children.set(child, {name, path: child, kind, deleted: true});
            parent = child;
        }
    }
    return folders;
}

function FileSearch({directory, query, locale, refreshKey, marks, fileStatuses, unsavedPaths, onOpen}:
    ProjectFolderExplorerProps & {query: string}) {
    const message = messagesFor(locale);
    const [index, setIndex] = React.useState<{files: ExplorerEntry[]; failed: boolean}>();
    React.useEffect(() => {
        let current = true;
        setIndex(undefined);
        const files: ExplorerEntry[] = [];
        let failed = false;
        const walk = async (folder: FileSystemDirectoryHandle, base: string) => {
            try {
                for await (const entry of (folder as IterableDirectory).values()) {
                    if (!current) return;
                    if (hiddenEntry(entry.name)) continue;
                    const path = base + entry.name;
                    if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, path + '/');
                    else files.push({path, name: entry.name, kind: 'file'});
                }
            } catch {
                failed = true;
            }
        };
        void walk(directory, '').then(() => {
            if (current) setIndex({files, failed});
        });
        return () => {current = false;};
    }, [directory, refreshKey]);

    const paths = deletedPaths(fileStatuses, marks);
    const files = new Map(index?.files.map(entry => [entry.path, entry]));
    for (const path of paths) {
        if (!files.has(path)) files.set(path, {name: path.split('/').pop()!, path, kind: 'file'});
    }
    const matches = [...files.values()].filter(entry => entry.path.toLowerCase().includes(query))
        .sort((a, b) => a.path.localeCompare(b.path, locale, {numeric: true}));
    return <div className={prefix} role="group" aria-label={message.results}>
        {matches?.map(entry => {
            const unsaved = unsavedPaths?.has(entry.path);
            const status = fileStatuses?.get(entry.path);
            const change = status?.change ?? marks?.get(entry.path);
            const accessibleName = [entry.path, ...fileStatusLabels(message, unsaved, status, change)]
                .filter(Boolean).join(message.separator);
            return <button key={entry.path} type="button" className={`${prefix}-search-result`}
                aria-label={accessibleName} title={accessibleName} data-staged={status?.staged ? '' : undefined}
                data-revision={status?.revision} disabled={paths.has(entry.path)} onClick={() => onOpen?.(entry)}>
                <span className={`${prefix}-name`} data-git-change={change} data-revision={status?.revision}>{entry.path}</span>
                <FileStatusMarkers unsaved={unsaved} change={change}/>
            </button>;
        })}
        {!index ? <p role="status">{message.loading}</p> : index.failed ? <p role="status">{message.failed}</p> :
            !matches?.length && <p role="status">{message.noMatches}</p>}
    </div>;
}

function Explorer({directory, locale, descriptions, marks, fileStatuses, unsavedPaths, refreshKey,
    onOpen, label, mutate, git, isCurrent, openInSystem}: ProjectFolderExplorerProps) {
    const message = messagesFor(locale);
    const actions = actionMessages(locale);
    const [handles] = React.useState(() => new Map<string, FileSystemDirectoryHandle>([[rootId, directory]]));
    const [files] = React.useState(() => new Map<string, FileSystemFileHandle>());
    const [loadedFolders] = React.useState(() => new Set<string>());
    const [rootLoaded, setRootLoaded] = React.useState(false);
    const [drag, setDrag] = React.useState<string | null>(null);
    const [move, setMove] = React.useState<{entry: ExplorerEntry; destinations: ReadonlySet<string>}>();
    const [menu, setMenu] = React.useState<{entry: ExplorerEntry; anchor: MenuAnchor}>();
    const [dialog, setDialog] = React.useState<{entry: ExplorerEntry; anchor: MenuAnchor; action: FileAction}>();
    const [feedback, setFeedback] = React.useState('');
    const [working, setWorking] = React.useState(false);
    const running = React.useRef(false);
    const container = React.useRef<HTMLDivElement>(null);
    const [clipboard, setClipboard] = React.useState<{entry: ExplorerEntry; cut: boolean}>();
    // The file under the pointer, read before a drag starts, since a drag must have its data at once.
    const dragFile = React.useRef<{path: string; file?: File; url?: string}>();
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (dragFile.current?.url) URL.revokeObjectURL(dragFile.current.url);
        };
    }, []);
    const collator = React.useMemo(() => new Intl.Collator(locale, {numeric: true, sensitivity: 'base'}), [locale]);

    const directoryAt = async (id: string) => {
        let handle = handles.get(id);
        if (handle) return handle;
        handle = directory;
        for (const name of id.split('/')) handle = await handle.getDirectoryHandle(name);
        handles.set(id, handle);
        return handle;
    };
    const readFile = async (path: string) => {
        let handle = files.get(path);
        if (!handle) {
            const parts = path.split('/');
            const name = parts.pop()!;
            handle = await (parts.length ? await directoryAt(parts.join('/')) : directory).getFileHandle(name);
        }
        return handle.getFile();
    };
    const deleted = React.useMemo(() => deletedChildren(deletedPaths(fileStatuses, marks)), [fileStatuses, marks]);
    const [remembered] = React.useState(() => readExplorerState(directory));
    const remember = (change: Partial<ExplorerTreeState>) => {
        const previous = readExplorerState(directory) ?? {expanded: []};
        const next = {...previous, ...change};
        if (!next.selected) delete next.selected;
        writeExplorerState(directory, next);
    };
    const compareNodes = (a: ExplorerNode, b: ExplorerNode) =>
        (a.kind === 'directory' ? 0 : 1) - (b.kind === 'directory' ? 0 : 1) ||
        collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const tree = useTree<ExplorerNode>({
        rootItemId: rootId,
        // The tree comes back as it was left, or as the folder's screen state saved it.
        initialState: {expandedItems: [...remembered?.expanded ?? []],
            selectedItems: remembered?.selected ? [remembered.selected] : [], focusedItem: remembered?.selected ?? null},
        setExpandedItems: expanded => remember({expanded: expanded as string[]}),
        setSelectedItems: selected => remember({selected: (selected as string[])[0]}),
        getItemName: item => item.getItemData()?.name ?? '',
        isItemFolder: item => item.getItemData()?.kind === 'directory',
        createLoadingItemData: () => ({name: '', path: '', kind: 'file'}),
        onPrimaryAction: item => {
            const data = item.getItemData();
            if (data?.kind === 'file' && !data.deleted && (fileStatuses?.get(data.path)?.change ?? marks?.get(data.path)) !== 'deleted') onOpen?.({path: data.path, name: data.name, kind: 'file'});
        },
        onLoadedChildren: id => {if (id === rootId) setRootLoaded(true);},
        dataLoader: {
            getItem: async id => {
                if (id === rootId) return {name: directory.name, path: '', kind: 'directory'};
                const parts = id.split('/');
                const name = parts.pop()!;
                const parent = parts.length ? await directoryAt(parts.join('/')) : directory;
                try {
                    await parent.getDirectoryHandle(name);
                    return {name, path: id, kind: 'directory'};
                } catch {
                    await parent.getFileHandle(name);
                    return {name, path: id, kind: 'file'};
                }
            },
            getChildrenWithData: async id => {
                const base = id === rootId ? '' : `${id}/`;
                const missingChildren = deleted.get(id);
                const nodes = new Map(missingChildren);
                try {
                    const handle = await directoryAt(id);
                    for await (const entry of (handle as IterableDirectory).values()) {
                        if (hiddenEntry(entry.name)) continue;
                        const path = base + entry.name;
                        if (entry.kind === 'directory') handles.set(path, entry as FileSystemDirectoryHandle);
                        else files.set(path, entry as FileSystemFileHandle);
                        nodes.set(path, {name: entry.name, path, kind: entry.kind});
                    }
                } catch (error) {
                    if (!missingChildren || (error as DOMException).name !== 'NotFoundError') {
                        return [{id: errorId(id), data: {name: failure(error, message), path: '', kind: 'error'}}];
                    }
                }
                loadedFolders.add(id);
                return [...nodes.values()].sort(compareNodes).map(data => ({id: data.path, data}));
            }
        },
        features: [asyncDataLoaderFeature, selectionFeature, hotkeysCoreFeature]
    });
    // The React 17 hook of Headless Tree 1.8.0 never marks the tree as mounted, unlike its React 18 hook, so every state
    // update and rebuild would wait forever. Marking it here also runs the rebuild that the hook queued on mount.
    React.useEffect(() => {
        tree.setMounted(true);
        return () => tree.setMounted(false);
    }, [tree]);
    // A project opened again with this folder shows the tree its screen state saved.
    React.useEffect(() => subscribeExplorerState(directory, state => {
        tree.applySubStateUpdate('expandedItems', [...state.expanded]);
        tree.applySubStateUpdate('selectedItems', state.selected ? [state.selected] : []);
        tree.applySubStateUpdate('focusedItem', state.selected ?? null);
        tree.rebuildTree();
    }), [tree, directory]);
    const lastRefresh = React.useRef({refreshKey, deleted});
    React.useEffect(() => {
        const previous = lastRefresh.current;
        lastRefresh.current = {refreshKey, deleted};
        const affected = [...loadedFolders].filter(id => {
            if (previous.refreshKey !== refreshKey) return true;
            const before = previous.deleted.get(id);
            const after = deleted.get(id);
            return before?.size !== after?.size || [...after ?? []].some(([path, node]) => before?.get(path)?.kind !== node.kind);
        });
        void Promise.all(affected.map(id => tree.getItemInstance(id).invalidateChildrenIds(true)));
    }, [tree, loadedFolders, refreshKey, deleted]);

    const errorText = (error: unknown) => {
        if (error instanceof ExplorerFileError) return actions[error.code];
        if (error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)) return actions.denied;
        if (error instanceof FolderError && error.code === 'conflict') return actions.conflict;
        return actions.failed;
    };
    const run = async (operation: () => Promise<string | void>) => {
        if (running.current) return;
        running.current = true;
        setWorking(true);
        setFeedback('');
        try {
            const result = await operation();
            if (mounted.current) setFeedback(result ?? '');
        } catch (error) {
            if (mounted.current) setFeedback(errorText(error));
        } finally {
            running.current = false;
            if (mounted.current) setWorking(false);
        }
    };
    const write = (path: string, operation: (parent: FileSystemDirectoryHandle, guard: () => void) => Promise<void>) =>
        mutate!(async guard => {
            const permission = (directory as FileSystemDirectoryHandle & {
                requestPermission?(options: {mode: 'readwrite'}): Promise<PermissionState>;
            }).requestPermission;
            if (permission && await permission.call(directory, {mode: 'readwrite'}) !== 'granted') {
                throw new DOMException('Write permission denied', 'NotAllowedError');
            }
            guard();
            const parent = await resolveExplorerDirectory(directory, path);
            guard();
            await operation(parent, guard);
        });
    const reread = async (path: string, expand = false) => {
        if (!mounted.current) return;
        const parent = path ? tree.getItemInstance(path) : tree.getRootItem();
        if (expand && path && !parent.isExpanded()) parent.expand();
        await parent.invalidateChildrenIds(true);
    };
    const forget = (path: string) => {
        const cache = tree.getDataRef() as React.MutableRefObject<{childrenIds: Record<string, string[]>}>;
        for (const id of handles.keys()) {
            if (id !== path && !id.startsWith(`${path}/`)) continue;
            delete cache.current.childrenIds[id];
            loadedFolders.delete(id);
            handles.delete(id);
        }
        for (const id of files.keys()) if (id === path || id.startsWith(`${path}/`)) files.delete(id);
    };
    const dropPath = (target: EventTarget) =>
        (target as Element).closest('[data-drop-directory]')?.getAttribute('data-drop-directory') ?? '';
    const moveDropPath = (target: EventTarget) => {
        const row = (target as Element).closest<HTMLButtonElement>(`.${prefix}-item`);
        const path = row ? row.getAttribute('data-move-directory') : '';
        return path !== null && move?.destinations.has(path) ? path : null;
    };
    const startMove = (event: React.DragEvent<HTMLButtonElement>, entry: ExplorerEntry) => {
        if (running.current || dialog) {
            event.preventDefault();
            return;
        }
        event.stopPropagation();
        setMenu(undefined);
        setDrag(null);
        event.dataTransfer.effectAllowed = 'copyMove';
        event.dataTransfer.setData(entryDragType, entry.path);
        const ready = dragFile.current;
        if (ready?.path === entry.path && ready.file) {
            // Chromium browsers write this file where it is dropped outside the browser.
            ready.url ??= URL.createObjectURL(ready.file);
            event.dataTransfer.setData('DownloadURL', `${ready.file.type || 'application/octet-stream'}:${entry.name}:${ready.url}`);
        }
        const row = event.currentTarget;
        const document = row.ownerDocument;
        const image = document.createElement('div');
        image.className = `${prefix}-drag-image`;
        const icon = row.querySelector(`.${prefix}-icon`);
        if (icon) image.appendChild(icon.cloneNode(true));
        const name = document.createElement('span');
        name.className = `${prefix}-name`;
        name.textContent = entry.name;
        image.appendChild(name);
        document.body.appendChild(image);
        event.dataTransfer.setDragImage(image, -12, -12);
        document.defaultView?.requestAnimationFrame(() => image.remove());

        setMove({entry, destinations: new Set()});
        const candidates = ['', ...tree.getItems().filter(item => item.isFolder()).map(item => item.getId())];
        void Promise.all(candidates.filter(path => canMoveExplorerEntry(entry.path, path)).map(async path => {
            try {
                return await explorerNameAvailable(await directoryAt(path || rootId), entry.name) ? path : null;
            } catch {
                return null;
            }
        })).then(paths => {
            if (mounted.current) setMove(current => current?.entry === entry ?
                {entry, destinations: new Set(paths.filter(path => path !== null))} : current);
        });
    };
    const prepareDrag = (entry: ExplorerEntry) => {
        if (dragFile.current?.url) URL.revokeObjectURL(dragFile.current.url);
        const next: NonNullable<typeof dragFile.current> = {path: entry.path};
        dragFile.current = next;
        void readFile(entry.path).then(file => {next.file = file;}, () => {});
    };
    const endMove = () => {
        setMove(undefined);
        setDrag(null);
    };
    const dropMove = (event: React.DragEvent<HTMLDivElement>, entry: ExplorerEntry) => {
        event.preventDefault();
        event.stopPropagation();
        const path = moveDropPath(event.target);
        endMove();
        if (path === null || event.dataTransfer.getData(entryDragType) !== entry.path) return;
        void run(async () => {
            let moved = false;
            try {
                await write(path, (destination, guard) => moveExplorerEntry(directory, entry, destination, path, guard));
                moved = true;
            } finally {
                if (mounted.current) forget(entry.path);
                await reread(parentPath(entry.path));
                await reread(path, moved);
                await git?.refresh();
            }
        });
    };
    const acceptsFiles = (event: React.DragEvent) => Boolean(mutate && event.dataTransfer.types.includes('Files'));
    const drop = (event: React.DragEvent<HTMLDivElement>) => {
        if (move && event.dataTransfer.types.includes(entryDragType)) return dropMove(event, move.entry);
        if (!acceptsFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setDrag(null);
        importFiles(event.dataTransfer, dropPath(event.target));
    };
    /** Copies the files and folders of a drop or a paste into the folder at `path`. Call it while the event runs. */
    const importFiles = (transfer: DataTransfer, path: string) => {
        const items = Array.from(transfer.items);
        const problems: string[] = [];
        // A folder's handle has to be asked for while the drop event runs; the items are emptied after it.
        type Dropped = {name: string; file: File} | {name: string; folder: Promise<FileSystemHandle | null>};
        const dropped: Dropped[] =
            items.length ? items.flatMap((item): Dropped[] => {
                if (item.kind !== 'file') return [];
                const entry = item.webkitGetAsEntry?.();
                if (entry?.isDirectory) {
                    const folder = (item as DataTransferItem & {
                        getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
                    }).getAsFileSystemHandle?.();
                    if (folder) return [{name: entry.name, folder}];
                    problems.push(`${entry.name} — ${actions.filesOnly}`);
                    return [];
                }
                const file = item.getAsFile();
                return file ? [{name: file.name, file}] : [];
            }) : Array.from(transfer.files, file => ({name: file.name, file}));
        void run(async () => {
            if (!dropped.length) return problems.join('\n') || actions.filesOnly;
            try {
                await write(path, async (parent, guard) => {
                    for (const item of dropped) {
                        guard();
                        try {
                            if ('file' in item) {
                                await copyExplorerFile(parent, item.file, guard);
                                continue;
                            }
                            const folder = await item.folder;
                            if (folder?.kind !== 'directory') throw new DOMException('Not a folder', 'NotFoundError');
                            await copyExplorerDirectory(parent, folder as FileSystemDirectoryHandle, guard);
                        } catch (error) {problems.push(`${actions.copyFailed} ${item.name} — ${errorText(error)}`);}
                    }
                });
            } finally {
                await reread(path, true);
                await git?.refresh();
            }
            return problems.join('\n');
        });
    };
    const paste = (path: string) => {
        if (!clipboard) return;
        const {entry, cut} = clipboard;
        if (cut && parentPath(entry.path) === path) return;
        void run(async () => {
            let done = false;
            try {
                await write(path, (destination, guard) => cut ?
                    moveExplorerEntry(directory, entry, destination, path, guard) :
                    duplicateExplorerEntry(directory, entry, destination, path, guard));
                done = true;
                if (cut && mounted.current) setClipboard(undefined);
            } finally {
                if (cut) {
                    if (mounted.current) forget(entry.path);
                    await reread(parentPath(entry.path));
                }
                await reread(path, done);
                await git?.refresh();
            }
        });
    };
    const exportEntry = (entry: ExplorerEntry) => {
        const browser = container.current!.ownerDocument.defaultView as Window & {
            showDirectoryPicker?(options: {mode: 'readwrite'}): Promise<FileSystemDirectoryHandle>;
        };
        void run(async () => {
            if (entry.kind === 'file') {
                const url = URL.createObjectURL(await readFile(entry.path));
                const link = browser.document.createElement('a');
                link.href = url;
                link.download = entry.name;
                link.click();
                browser.setTimeout(() => URL.revokeObjectURL(url), 60000);
                return;
            }
            let destination;
            try {
                destination = await browser.showDirectoryPicker!({mode: 'readwrite'});
            } catch (error) {
                if ((error as DOMException).name === 'AbortError') return;
                throw error;
            }
            // Copying the folder into itself would never end.
            if (await (await directoryAt(entry.path)).resolve(destination)) throw new ExplorerFileError('invalidDestination');
            await copyExplorerDirectory(destination, await directoryAt(entry.path), () => {});
        });
    };
    const openWithSystem = (entry: ExplorerEntry) => void run(async () => {
        if (!await openInSystem!(await readFile(entry.path), entry)) return actions.openFailed;
    });
    const canExport = (entry: ExplorerEntry) => entry.kind === 'file' ||
        typeof (container.current?.ownerDocument.defaultView as {showDirectoryPicker?: unknown} | null)?.showDirectoryPicker === 'function';
    const rowOf = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>(`.${prefix}-item`);
    const entryOf = (row?: HTMLElement | null): ExplorerEntry | undefined => {
        const path = row?.getAttribute('data-path');
        if (!path || !row!.hasAttribute('data-drop-directory')) return undefined;
        const {name, kind} = tree.getItemInstance(path).getItemData();
        return {path, name, kind: kind as ExplorerEntry['kind']};
    };
    // Copies through the page's clipboard too, so that a later copy made in another app is the one pasted.
    const hold = (entry: ExplorerEntry, cut: boolean, transfer?: DataTransfer | null) => {
        transfer?.setData('text/plain', entry.path);
        transfer?.setData(entryDragType, entry.path);
        setClipboard({entry, cut});
    };
    const copyFromMenu = (entry: ExplorerEntry, cut: boolean) => {
        const {ownerDocument} = container.current!;
        // The event goes to wherever the selection is, not to the row.
        const copy = (event: ClipboardEvent) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            hold(entry, cut, event.clipboardData);
        };
        hold(entry, cut);
        ownerDocument.addEventListener('copy', copy, true);
        ownerDocument.execCommand('copy');
        ownerDocument.removeEventListener('copy', copy, true);
    };
    const shortcut = (event: KeyboardEvent) => {
        if (!mutate || running.current) return;
        const command = event.metaKey || event.ctrlKey;
        const key = event.key.toLowerCase();
        // The clipboard event that follows does the work.
        if (command && !event.altKey && !event.shiftKey && ['c', 'x', 'v'].includes(key)) {event.stopPropagation(); return;}
        const action = event.key === 'F2' ? 'rename' :
            event.key === 'Delete' || (event.metaKey && event.key === 'Backspace') ? 'delete' : undefined;
        if (!action) return;
        event.stopPropagation();
        const row = rowOf(event.target);
        const entry = entryOf(row);
        if (!row || !entry) return;
        event.preventDefault();
        const {left, bottom} = row.getBoundingClientRect();
        setDialog({entry, anchor: {row, x: left, y: bottom}, action});
    };
    const useClipboard = (event: ClipboardEvent) => {
        if (!mutate || running.current || !event.clipboardData) return;
        event.stopPropagation();
        if (event.type === 'paste') {
            event.preventDefault();
            const path = dropPath(event.target!);
            if (clipboard && event.clipboardData.getData(entryDragType) === clipboard.entry.path) paste(path);
            else if (event.clipboardData.types.includes('Files')) importFiles(event.clipboardData, path);
            return;
        }
        const entry = entryOf(rowOf(event.target));
        if (!entry) return;
        event.preventDefault();
        hold(entry, event.type === 'cut', event.clipboardData);
    };
    const nativeEvents = React.useRef({shortcut, useClipboard});
    nativeEvents.current = {shortcut, useClipboard};
    // React 16 listens on the document, too late to keep these keys from the block editor, which would also copy, paste
    // or delete the selected block.
    React.useEffect(() => {
        const node = container.current!;
        const key = (event: KeyboardEvent) => nativeEvents.current.shortcut(event);
        const transfer = (event: ClipboardEvent) => nativeEvents.current.useClipboard(event);
        node.addEventListener('keydown', key);
        for (const type of ['copy', 'cut', 'paste'] as const) node.addEventListener(type, transfer);
        return () => {
            node.removeEventListener('keydown', key);
            for (const type of ['copy', 'cut', 'paste'] as const) node.removeEventListener(type, transfer);
        };
    }, []);
    const closeMenu = (restoreFocus: boolean) => {
        setMenu(undefined);
        if (restoreFocus && menu?.anchor.row.isConnected) menu.anchor.row.focus({preventScroll: true});
    };
    const showMenu = (event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, entry: ExplorerEntry) => {
        if (running.current || (!mutate && !git && !openInSystem)) return;
        event.preventDefault();
        event.stopPropagation();
        const row = event.currentTarget;
        const rect = row.getBoundingClientRect();
        const pointer = 'clientX' in event && (event.clientX || event.clientY);
        setMenu({entry, anchor: {row, x: pointer ? event.clientX : rect.left, y: pointer ? event.clientY : rect.bottom}});
    };
    const submitFileAction = (name: string, kind: NewFileKind) => {
        if (!dialog) return;
        const {entry, action} = dialog;
        setDialog(undefined);
        if (action === 'rename' && entry.name === name) return;
        void run(async () => {
            const creates = action === 'createFolder' || action === 'createFile';
            const parent = creates && entry.kind === 'directory' ? entry.path : parentPath(entry.path);
            const file = action === 'createFile' ? await newFile(container.current!.ownerDocument, name, kind) : undefined;
            let changed = false;
            try {
                await write(parent, (handle, guard) => {
                    if (file) return copyExplorerFile(handle, file, guard);
                    if (action === 'createFolder') return createExplorerDirectory(handle, name, guard);
                    if (action === 'rename') return renameExplorerEntry(handle, entry, name, guard);
                    return deleteExplorerEntry(handle, entry, guard);
                });
                changed = true;
            } finally {
                if (mounted.current && !creates) forget(entry.path);
                await reread(parent, creates && changed);
                await git?.refresh();
            }
            if (file && mounted.current) onOpen?.({path: parent ? `${parent}/${name}` : name, name, kind: 'file'});
        });
    };
    const renderItem = (item: ItemInstance<ExplorerNode>) => {
        const data = item.getItemData();
        const itemProps = item.getProps();
        const level = item.getItemMeta().level;
        const folder = item.isFolder();
        const expanded = folder && item.isExpanded();
        const status = data?.kind === 'file' ? fileStatuses?.get(data.path) : undefined;
        const unsaved = data?.kind === 'file' && unsavedPaths?.has(data.path);
        const change = data?.deleted ? 'deleted' : status?.change ?? (data?.kind === 'file' ? marks?.get(data.path) : undefined);
        const entry: ExplorerEntry | undefined = data?.path && data.kind !== 'error' && change !== 'deleted' ?
            {path: data.path, name: data.name, kind: data.kind} : undefined;
        const description = data && data.kind !== 'error' ? descriptions?.get(data.path) : undefined;
        const icon = !data || data.kind === 'error' ? undefined :
            folder ? (expanded ? 'folder-open' : 'folder') : iconFor(data.name);
        const accessibleName = [item.getItemName(), ...fileStatusLabels(message, unsaved, status, change), description]
            .filter(Boolean).join(message.separator);
        const moveDestination = entry?.kind === 'directory' && move?.destinations.has(entry.path);
        const moveActive = moveDestination && drag === entry.path;
        const rows = [
            <button {...itemProps} key={item.getId()} type="button" aria-label={accessibleName}
                className={`${prefix}-item${data?.kind === 'error' ? ` ${prefix}-error` : ''}`} style={indent(level)}
                data-path={data?.path} data-staged={status?.staged ? '' : undefined} data-revision={status?.revision}
                aria-disabled={change === 'deleted' && !folder ? true : undefined}
                title={accessibleName || undefined}
                data-drop-directory={entry?.kind === 'directory' ? entry.path : entry ? parentPath(entry.path) : undefined}
                data-drop-active={entry?.kind === 'directory' && drag === entry.path ? '' : undefined}
                data-move-directory={entry?.kind === 'directory' ? entry.path : undefined}
                data-move-unavailable={move && !moveDestination ? '' : undefined}
                data-move-active={moveActive ? '' : undefined}
                data-cut={clipboard?.cut && entry && clipboard.entry.path === entry.path ? '' : undefined}
                onPointerDown={entry?.kind === 'file' && mutate ? () => prepareDrag(entry) : undefined}
                draggable={entry && mutate ? !working : undefined}
                onDragStart={entry && mutate ? event => startMove(event, entry) : undefined}
                onDragEnd={entry && mutate ? endMove : undefined}
                aria-haspopup={entry && (mutate || git || openInSystem) ? 'menu' : undefined}
                onContextMenu={entry ? event => showMenu(event, entry) : undefined}
                onKeyDown={entry ? event => {
                    if ((mutate || git || openInSystem) && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) showMenu(event, entry);
                    else itemProps.onKeyDown?.(event);
                } : itemProps.onKeyDown}>
                <span className={`${prefix}-caret`} aria-hidden="true">{folder ? (expanded ? '▾' : '▸') : ''}</span>
                {icon ? <Icon kind={icon} path={data!.path} readFile={icon === 'image' && change !== 'deleted' ? readFile : undefined} /> : null}
                <span className={`${prefix}-label`}>
                    <span className={`${prefix}-filename`}>
                        <span className={`${prefix}-name`} data-git-change={change} data-revision={status?.revision}>{item.getItemName()}</span>
                        <FileStatusMarkers unsaved={unsaved} change={change}/>
                    </span>
                </span>
                {description ? <span className={`${prefix}-description`} aria-hidden="true">{description}</span> : null}
            </button>
        ];
        if (expanded && item.isLoading()) {
            rows.push(<div key={`${item.getId()}\0loading`} className={`${prefix}-status`} role="status"
                style={indent(level + 1)}>{message.loading}</div>);
        }
        return rows;
    };
    const items = tree.getItems();
    return (
        <div ref={container} className={`${prefix}${mutate ? ` ${prefix}-drop` : ''}`}
            onContextMenu={mutate && (event => {
                // The empty area stands for the folder itself. The menu and dialogs are portaled, but bubble here.
                if (event.currentTarget.contains(event.target as Node) && !rowOf(event.target)) {
                    showMenu(event, {path: '', name: directory.name, kind: 'directory'});
                }
            })}
            data-drop-active={drag === '' ? '' : undefined} onDrop={drop}
            onDragOver={event => {
                if (move && event.dataTransfer.types.includes(entryDragType)) {
                    const path = running.current ? null : moveDropPath(event.target);
                    event.stopPropagation();
                    if (path !== null) event.preventDefault();
                    event.dataTransfer.dropEffect = path === null ? 'none' : 'move';
                    setDrag(path);
                    return;
                }
                if (!acceptsFiles(event)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = running.current ? 'none' : 'copy';
                if (!running.current) setDrag(dropPath(event.target));
            }}
            onDragLeave={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag(null);
            }}>
            <style>{css + actionCss}</style>
            <div {...tree.getContainerProps(label ?? message.label)}>
                {items.map(renderItem)}
            </div>
            {items.length ? null : (
                <div className={`${prefix}-status`} role="status">{rootLoaded ? message.empty : message.loading}</div>
            )}
            {working || feedback ? <div className={`${prefix}-feedback`} role={feedback ? 'alert' : 'status'}>
                {feedback || actions.working}
            </div> : null}
            {menu ? <ExplorerMenu anchor={menu.anchor} label={actions.actions} close={closeMenu} actions={[
                ...(mutate ? [
                    {label: actions.createFile, run: () => {closeMenu(false); setDialog({...menu, action: 'createFile'});}},
                    {label: actions.createFolder, run: () => {closeMenu(false); setDialog({...menu, action: 'createFolder'});}}
                ] : []),
                ...(mutate && menu.entry.path ? [
                    {label: actions.cut, run: () => {closeMenu(true); copyFromMenu(menu.entry, true);}},
                    {label: actions.copy, run: () => {closeMenu(true); copyFromMenu(menu.entry, false);}}
                ] : []),
                ...(mutate && clipboard ? [{label: actions.paste, run: () => {
                    closeMenu(true);
                    paste(menu.entry.kind === 'directory' ? menu.entry.path : parentPath(menu.entry.path));
                }}] : []),
                ...(openInSystem && menu.entry.kind === 'file' ? [{label: actions.openInSystem,
                    run: () => {closeMenu(true); openWithSystem(menu.entry);}}] : []),
                ...(mutate && menu.entry.path && canExport(menu.entry) ? [{label: actions.exportEntry,
                    run: () => {closeMenu(true); exportEntry(menu.entry);}}] : []),
                ...(mutate && menu.entry.path ? [
                    {label: actions.rename, run: () => {closeMenu(false); setDialog({...menu, action: 'rename'});}},
                    {label: actions.delete, run: () => {closeMenu(false); setDialog({...menu, action: 'delete'});}}
                ] : []),
                ...(git && menu.entry.path ? (['stage', 'unstage'] as const).map(kind => ({label: actions[kind], run: () => {
                    closeMenu(true);
                    void run(async () => {
                        const result = await git.change(kind, menu.entry, isCurrent ?? (() => mounted.current));
                        if (!result.done) return result.error ?? actions.conflict;
                    });
                }})) : [])
            ]} /> : null}
            {dialog ? <ExplorerFileDialog anchor={dialog.anchor} name={dialog.entry.name} folder={dialog.entry.kind === 'directory'}
                action={dialog.action} message={actions} close={() => setDialog(undefined)} submit={submitFileAction} /> : null}
        </div>
    );
}

let nextKey = 0;
const keys = new WeakMap<FileSystemDirectoryHandle, number>();
const keyFor = (directory: FileSystemDirectoryHandle) => {
    if (!keys.has(directory)) keys.set(directory, nextKey++);
    return keys.get(directory)!;
};

/**
 * A tree of a folder for the Editor's side panel, built on Headless Tree. Folders load when expanded, folders
 * sort before files, and `.git` is hidden. Keyboard: arrow keys, Home and End move and expand; Enter or Space opens a
 * file. Needs React 16.14–18 from the host.
 */
export function ProjectFolderExplorer(props: ProjectFolderExplorerProps) {
    // A new directory starts a new tree, so cached entries and expanded folders never leak between folders.
    const query = props.query?.trim().toLowerCase();
    return <React.Fragment key={keyFor(props.directory)}>
        <div hidden={Boolean(query)}><Explorer {...props} /></div>
        {query && <FileSearch {...props} query={query} />}
    </React.Fragment>;
}

/** Follows marks for the files under `directory`, by path relative to it. Returns the function that stops it. */
export type FollowMarks = (directory: FileSystemDirectoryHandle,
    update: (marks: ReadonlyMap<string, ExplorerMark>) => void) => () => void;
export type FollowFileStatuses = (directory: FileSystemDirectoryHandle,
    update: (statuses: ReadonlyMap<string, ExplorerFileStatus>) => void) => () => void;
type FolderViewProps = {
    vm: object;
    locale?: string;
    /** Saves the current project to the selected storage location. */
    createFolder?(location?: ProjectFolderLocation): Promise<unknown>;
    marks?: FollowMarks;
    fileStatuses?: FollowFileStatuses;
    /** Reports unsaved text edits in open file tabs for the given folder. */
    followFileEdits?(directory: FileSystemDirectoryHandle, update: (paths: readonly string[]) => void): () => void;
    query?: string;
    git?: FollowExplorerGit;
    /** Opens a file in the default app of the operating system. */
    openInSystem?: ProjectFolderExplorerProps['openInSystem'];
    /** Opens a transient file tab in the host workspace. */
    openFile?(request: FilePreviewRequest): boolean;
    /** Reads the latest committed version of a file, when the host has access to a Git repository. */
    readBaseline?: ReadFileBaseline;
    /** Opens text files in VSCode through the host application instead of the loopback companion. */
    externalEditor?: ExternalEditorPort;
};
export type {ExternalEditorPort} from './external-file-editor.js';
export type {FileBaseline, FilePreviewRequest, ReadFileBaseline} from './file-preview.js';

const readJson = async (directory: FileSystemDirectoryHandle, name: string): Promise<Json> =>
    JSON.parse(await (await (await directory.getFileHandle(name)).getFile()).text());

function FolderView({vm, locale = 'en', marks: followMarks, fileStatuses: followStatuses, git: followGit,
    openFile, readBaseline, externalEditor, query, followFileEdits, createFolder, openInSystem}: FolderViewProps) {
    const message = messagesFor(locale);
    const [creating, setCreating] = React.useState(false);
    const [createError, setCreateError] = React.useState('');
    const create = async (location: ProjectFolderLocation) => {
        if (!createFolder || creating) return;
        setCreating(true);
        setCreateError('');
        try {
            await createFolder(location);
        } catch {
            setCreateError(message.createFailed);
        } finally {
            setCreating(false);
        }
    };
    const [{folder, directory, version}, setFollowed] = React.useState<{
        folder?: FollowedFolder; directory: FileSystemDirectoryHandle | null; version: number;
    }>({directory: null, version: 0});
    React.useEffect(() => followProjectFolder(vm, (folder, directory) =>
        setFollowed(previous => ({folder, directory, version: previous.version + 1}))), [vm]);
    // The descriptions come from the folder's project file as last saved, read again after each save.
    const [descriptions, setDescriptions] = React.useState<ReadonlyMap<string, string>>();
    React.useEffect(() => {
        let current = true;
        setDescriptions(undefined);
        if (!directory) return;
        Promise.all([readJson(directory, projectFile), readJson(directory, manifestFile).catch(() => undefined)]).then(([project, manifest]) => {
            if (current && isObject(project)) setDescriptions(describeProjectFolder(project as Project, locale, {manifest}));
        }, () => {});
        return () => {current = false;};
    }, [directory, version, locale]);
    const [marks, setMarks] = React.useState<ReadonlyMap<string, ExplorerMark>>();
    const [unavailable, setUnavailable] = React.useState<FileSystemDirectoryHandle>();
    React.useEffect(() => {
        setMarks(undefined);
        if (!directory || !followMarks) return;
        return followMarks(directory, setMarks);
    }, [directory, followMarks]);
    const [statuses, setStatuses] = React.useState<{directory: FileSystemDirectoryHandle; paths: ReadonlyMap<string, ExplorerFileStatus>}>();
    React.useEffect(() => {
        if (!directory || !followStatuses) return;
        return followStatuses(directory, paths => setStatuses({directory, paths}));
    }, [directory, followStatuses]);
    const [unsaved, setUnsaved] = React.useState<{directory: FileSystemDirectoryHandle; paths: ReadonlySet<string>}>();
    React.useEffect(() => {
        if (!folder || !directory) return;
        const update = () => {
            const paths = folder.unsavedPaths();
            if (paths) setUnsaved({directory, paths});
        };
        let timer: ReturnType<typeof setTimeout>;
        const schedule = () => {
            clearTimeout(timer);
            timer = setTimeout(update, 100);
        };
        update();
        const stop = folder.subscribeEdits(schedule);
        return () => {stop(); clearTimeout(timer);};
    }, [folder, directory, version]);
    const [fileEdits, setFileEdits] = React.useState<{directory: FileSystemDirectoryHandle; paths: readonly string[]}>();
    React.useEffect(() => {
        if (!directory || !followFileEdits) return;
        return followFileEdits(directory, paths => setFileEdits({directory, paths}));
    }, [directory, followFileEdits]);
    const [git, setGit] = React.useState<{directory: FileSystemDirectoryHandle; actions?: ExplorerGit}>();
    React.useEffect(() => {
        if (!directory || !followGit) return;
        return followGit(directory, actions => setGit({directory, actions}));
    }, [directory, followGit]);
    if (!folder) return null;
    if (!directory) {
        return <div className={`${prefix}-empty`}>
            <style>{css}</style>
            {createFolder ? <>
                <p>{message.storageIntro}</p>
                {(folder.locations ?? ['device']).map(location => <section key={location}
                    className={`${prefix}-storage`} data-project-folder-location={location}>
                    <h3>{location === 'device' ? message.deviceTitle : message.browserTitle}</h3>
                    {location === 'device' ? <>
                        <p>{message.deviceDescription}</p>
                        <p>{message.deviceNext}</p>
                        <p>{projectFolderOverwriteWarning(locale)}</p>
                    </> : <>
                        <p>{message.browserDescription}</p>
                        <p>{message.browserRetention}</p>
                        <p>{message.browserReopen}</p>
                    </>}
                    <button type="button" disabled={creating} onClick={() => void create(location)}>
                        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                            strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                            {storageIcons[location].map((d, index) => <path key={index} d={d} />)}
                        </svg>
                        <span>{location === 'device' ? message.deviceCreate : message.browserCreate}</span>
                    </button>
                </section>)}
                {creating && <p role="status">{message.creating}</p>}
                {createError && <p role="alert">{createError}</p>}
            </> : <>
                <p>{message.noFolder}</p>
                <button type="button" onClick={() => folder.open(locale)}>{message.open}</button>
            </>}
        </div>;
    }
    const unsavedPaths = new Set(unsaved?.directory === directory ? unsaved.paths : undefined);
    if (fileEdits?.directory === directory) for (const path of fileEdits.paths) unsavedPaths.add(path);
    return <>
        <ProjectFolderExplorer directory={directory} locale={locale} descriptions={descriptions} marks={marks}
            refreshKey={version} query={query} fileStatuses={statuses?.directory === directory ? statuses.paths : undefined}
            unsavedPaths={unsavedPaths} openInSystem={openInSystem}
            mutate={operation => folder.mutate(directory, operation)} isCurrent={() => folder.directory === directory}
            git={git?.directory === directory ? git.actions : undefined}
            onOpen={openFile && (entry => {
                const request = createFilePreview(directory, `${keyFor(directory)}/${entry.path}`, entry, locale, readBaseline, externalEditor,
                    () => folder.fileAdded(directory));
                setUnavailable(openFile(request) ? undefined : directory);
            })} />
        {unavailable === directory && <p className={`${prefix}-status ${prefix}-unavailable`} role="status">{message.unavailable}</p>}
    </>;
}

/**
 * Renders the explorer of the project folder open for `vm`, for a side panel of the host: its files with what each is
 * for, and `marks` (such as the Git status) when given. It follows the folder as it opens, closes and saves; with no
 * folder open it offers to create one when the host supplies a command, or to open an existing one.
 * It renders nothing while no project folder is mounted for `vm`.
 * Pass the same `marks` function across renders, or the marks are followed again.
 */
/** The placeholder of the search box above the project folder explorer. */
export const explorerSearchLabel = (locale = 'en') => /^ja(?:-|$)/i.test(locale) ? '作品のファイルを検索' : 'Search project files';

export function renderProjectFolderExplorer(createElement: (component: any, props: any, ...children: any[]) => any,
    props: FolderViewProps) {
    return createElement(FolderView, props);
}
