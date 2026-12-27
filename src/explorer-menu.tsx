import * as React from 'react';
import {createPortal} from 'react-dom';
import {newFileKinds, newFileName} from './new-file.js';
import type {NewFileKind} from './new-file.js';
import {PlusDialogActions, PlusDialogFrame} from '@kubohiroya/turbowarp-plus-editor-windows';

export const actionMessages = (locale = 'en') => locale.toLowerCase().startsWith('ja') ? {
    actions: 'ファイルとフォルダの操作', rename: '名前を変更…', renameTitle: '名前を変更', delete: '削除…', deleteTitle: '削除',
    createFile: '新規ファイルを作成…', createFileTitle: '新規ファイルを作成', fileName: 'ファイル名', fileKind: '種類',
    create: '作成', kinds: {txt: 'テキスト (.txt)', md: 'Markdown (.md)', json: 'JSON (.json)', yaml: 'YAML (.yaml)',
        js: 'JavaScript (.js)', ts: 'TypeScript (.ts)', html: 'HTML (.html)', css: 'CSS (.css)', svg: 'SVG 画像 (.svg)',
        png: 'PNG 画像 (.png)', wav: '音声 (.wav)', '': 'その他（拡張子も入力）'} as Record<NewFileKind, string>,
    cut: '切り取り', copy: 'コピー', paste: '貼り付け', exportEntry: 'コンピューターに書き出す…', openInSystem: '既定のアプリで開く',
    openFailed: 'このファイルを既定のアプリで開けませんでした。',
    createFolder: '新規フォルダを作成', folderName: 'フォルダ名', newName: '新しい名前', cancel: 'キャンセル', close: '閉じる',
    remove: (name: string, folder: boolean) => folder ? `「${name}」とその中身を削除しますか？` : `「${name}」を削除しますか？`,
    stage: '次のコミットに含める', unstage: '次のコミットから外す',
    working: '処理中…', copyFailed: 'コピーできませんでした', filesOnly: 'ファイルをドロップしてください。',
    invalidName: 'この名前は使用できません。', exists: '同じ名前のファイルまたはフォルダがあります。',
    invalidDestination: 'このフォルダには移動できません。',
    denied: 'このフォルダへの書き込みが許可されていません。', conflict: 'プロジェクトフォルダが変更されたか、別の操作が実行中です。',
    sourceChanged: '操作中に対象が変更されました。', originalKept: '元の項目を削除できなかったため、コピーを残しました。',
    cleanupFailed: '失敗したコピーを削除できませんでした。', failed: '操作を完了できませんでした。'
} : {
    actions: 'File and folder actions', rename: 'Rename…', renameTitle: 'Rename', delete: 'Delete…', deleteTitle: 'Delete',
    createFile: 'Create New File…', createFileTitle: 'Create New File', fileName: 'File name', fileKind: 'Type',
    create: 'Create', kinds: {txt: 'Text (.txt)', md: 'Markdown (.md)', json: 'JSON (.json)', yaml: 'YAML (.yaml)',
        js: 'JavaScript (.js)', ts: 'TypeScript (.ts)', html: 'HTML (.html)', css: 'CSS (.css)', svg: 'SVG image (.svg)',
        png: 'PNG image (.png)', wav: 'Sound (.wav)', '': 'Other (type the extension)'} as Record<NewFileKind, string>,
    cut: 'Cut', copy: 'Copy', paste: 'Paste', exportEntry: 'Export to Computer…', openInSystem: 'Open in Default App',
    openFailed: 'The file could not be opened in its default app.',
    createFolder: 'Create New Folder', folderName: 'Folder name', newName: 'New name', cancel: 'Cancel', close: 'Close',
    remove: (name: string, folder: boolean) => folder ? `Delete “${name}” and its contents?` : `Delete “${name}”?`,
    stage: 'Stage in Git', unstage: 'Unstage in Git',
    working: 'Working…', copyFailed: 'Could not copy', filesOnly: 'Drop files here.',
    invalidName: 'This name cannot be used.', exists: 'A file or folder with this name already exists.',
    invalidDestination: 'This item cannot be moved to that folder.',
    denied: 'Permission to write to this folder was not granted.', conflict: 'The project folder changed or another operation is running.',
    sourceChanged: 'The item changed during the operation.', originalKept: 'The original could not be removed, so the copy was kept.',
    cleanupFailed: 'The incomplete copy could not be removed.', failed: 'The operation could not be completed.'
};

export type ActionMessages = ReturnType<typeof actionMessages>;
export type MenuAnchor = {row: HTMLElement; x: number; y: number};
export type FileAction = 'createFile' | 'createFolder' | 'rename' | 'delete';

export const actionCss = `
.twpf-explorer-actions{position:fixed;z-index:2147483647;max-width:calc(100vw - 8px);padding:4px;
border:1px solid GrayText;border-radius:5px;background:Canvas;color:CanvasText;box-shadow:0 2px 8px #0004}
.twpf-explorer-actions button{display:block;width:100%;border:0;padding:.35em .65em;text-align:start;background:Canvas;color:CanvasText;
font:inherit;cursor:pointer;border-radius:3px}
.twpf-explorer-actions button:is(:hover,:focus-visible){background:Highlight;color:HighlightText}
.twpf-explorer-drop{min-height:100%;box-sizing:border-box}
.twpf-explorer [data-drop-active],.twpf-explorer[data-drop-active]{outline:2px solid Highlight;outline-offset:-2px}
.twpf-explorer-item[data-move-unavailable]{color:GrayText;opacity:.65;filter:grayscale(1)}
.twpf-explorer-item[data-cut]{opacity:.55}
.twpf-explorer-item[data-move-active] .twpf-explorer-name{font-weight:700}
.twpf-explorer-drag-image{position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none;
display:flex;align-items:center;gap:.4em;max-width:18em;white-space:nowrap;padding:.3em .5em;
border:1px solid GrayText;border-radius:4px;background:Canvas;color:CanvasText;box-shadow:0 2px 8px #0004}
.twpf-explorer-feedback{white-space:pre-wrap;overflow-wrap:anywhere;padding:.25em .5em}
/* Kept in sight below a list longer than its panel. */
.twpf-explorer-feedback,.twpf-explorer-unavailable{position:sticky;bottom:0;z-index:1;
background:var(--ui-primary,Canvas);color:var(--text-primary,CanvasText)}
.twpf-explorer-unavailable{opacity:1}
`;

export function ExplorerMenu({anchor, label, actions, close}: {
    anchor: MenuAnchor; label: string; actions: readonly {label: string; run(): void}[]; close(restoreFocus: boolean): void;
}) {
    const ref = React.useRef<HTMLDivElement>(null);
    const document = anchor.row.ownerDocument;
    React.useLayoutEffect(() => {
        const menu = ref.current!;
        const {width, height} = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(anchor.x, document.documentElement.clientWidth - width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(anchor.y, document.documentElement.clientHeight - height - 4))}px`;
        menu.querySelector('button')?.focus();
        const outside = (event: Event) => {
            if (!menu.contains(event.target as Node)) close(false);
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('focusin', outside, true);
        return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('focusin', outside, true);
        };
    }, [anchor]);
    return createPortal(<div ref={ref} role="menu" aria-label={label} className="twpf-explorer-actions"
        onKeyDown={event => {
            if (event.key === 'Tab') {close(true); return;}
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close(true);
                return;
            }
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = {ArrowDown: (index + 1) % buttons.length, ArrowUp: (index + buttons.length - 1) % buttons.length,
                Home: 0, End: buttons.length - 1}[event.key];
            if (next === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            buttons[next]?.focus();
        }}>
        {actions.map(action => <button key={action.label} type="button" role="menuitem" tabIndex={-1}
            onClick={action.run}>{action.label}</button>)}
    </div>, document.body);
}

/**
 * Asks for a folder name, a new name, or the go-ahead to delete, in the shared Plus dialog frame. The frame is portaled
 * to the body, where only the host's global stylesheet reaches, so its look comes from that stylesheet alone.
 */
export function ExplorerFileDialog({anchor, name, folder, action, message, close, submit}: {
    anchor: MenuAnchor; name: string; folder: boolean; action: FileAction; message: ActionMessages;
    close(): void; submit(name: string, kind: NewFileKind): void;
}) {
    const input = React.useRef<HTMLInputElement>(null);
    const [kind, setKind] = React.useState<NewFileKind>('txt');
    const title = action === 'createFile' ? message.createFileTitle : action === 'createFolder' ? message.createFolder : action === 'rename' ? message.renameTitle : message.deleteTitle;
    React.useLayoutEffect(() => () => {
        if (anchor.row.isConnected) anchor.row.focus({preventScroll: true});
    }, []);
    return createPortal(<PlusDialogFrame title={title} closeLabel={message.close} size="small"
        className="twpf-explorer-dialog" onRequestClose={close}>
        <form onSubmit={event => {
            event.preventDefault();
            const value = input.current?.value ?? name;
            submit(action === 'createFile' ? newFileName(value, kind) : value, kind);
        }}>
            {action === 'createFile' && <label style={{display: 'grid', gap: '.3em', marginBottom: '.7em'}}>{message.fileKind}
                <select value={kind} onChange={event => setKind(event.currentTarget.value as NewFileKind)}>
                    {newFileKinds.map(value => <option key={value} value={value}>{message.kinds[value]}</option>)}
                </select>
            </label>}
            {action === 'delete' ? <p className="tw-plus-dialog__message">{message.remove(name, folder)}</p> :
                <label style={{display: 'grid', gap: '.3em'}}>{action === 'rename' ? message.newName :
                    action === 'createFile' ? message.fileName : message.folderName}
                    <input ref={input} data-initial-focus="" defaultValue={action === 'rename' ? name : ''} required
                        onFocus={event => event.currentTarget.select()} />
                </label>}
            <PlusDialogActions>
                <button type="button" data-dialog-action="cancel" data-initial-focus={action === 'delete' ? '' : undefined}
                    onClick={close}>{message.cancel}</button>
                <button type="submit" data-dialog-action={action === 'delete' ? 'delete' : 'confirm'}>
                    {action === 'createFile' ? message.create : title}</button>
            </PlusDialogActions>
        </form>
    </PlusDialogFrame>, anchor.row.ownerDocument.body);
}
