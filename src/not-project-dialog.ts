// SPDX-License-Identifier: MPL-2.0
import {createPlusDialog, dialogAction} from '@kubohiroya/turbowarp-plus-editor-windows/dialog';

const messages = {
    en: {title: 'Cannot Open Folder', notProject: 'This folder is not a project folder.',
        notEmptyTitle: 'Cannot Use This Folder', notEmpty: 'Choose an empty folder.', ok: 'OK', close: 'Close'},
    ja: {title: 'フォルダを開けません', notProject: 'このフォルダはプロジェクトフォルダではありません。',
        notEmptyTitle: 'このフォルダは使えません', notEmpty: '空のフォルダを選んでください。', ok: 'OK', close: '閉じる'}
};

let dialogs = 0;

/** The message the dialog shows, for a host that tells the user in its own way. */
export const notProjectFolderMessage = (locale = 'en') => (locale.startsWith('ja') ? messages.ja : messages.en).notProject;

/**
 * Tells the user, in a modal dialog, that the folder they tried to open is not a project folder. Resolves when the
 * dialog closes, after the focus went back to where it was.
 */
export function showNotProjectFolderDialog({document, locale = 'en'}: {document: Document; locale?: string}): Promise<void> {
    const message = locale.startsWith('ja') ? messages.ja : messages.en;
    return showFolderErrorDialog(document, 'not-project', message.title, message.notProject, message.ok, message.close);
}

/** The message of the dialog for a folder that is not empty. */
export const folderNotEmptyMessage = (locale = 'en') => (locale.startsWith('ja') ? messages.ja : messages.en).notEmpty;

/**
 * Tells the user, in the same modal dialog, that the folder they chose for a new project is not empty. Resolves when
 * the dialog closes.
 */
export function showFolderNotEmptyDialog({document, locale = 'en'}: {document: Document; locale?: string}): Promise<void> {
    const message = locale.startsWith('ja') ? messages.ja : messages.en;
    return showFolderErrorDialog(document, 'not-empty', message.notEmptyTitle, message.notEmpty, message.ok, message.close);
}

async function showFolderErrorDialog(document: Document, kind: string, title: string, body: string, okLabel: string,
    closeLabel: string) {
    const returnFocus = document.activeElement as HTMLElement | null;
    const id = `tw-plus-project-folder-error-${++dialogs}`;
    const frame = createPlusDialog(document, {title, closeLabel, size: 'small'});
    const {dialog} = frame;
    dialog.dataset.projectFolderError = kind;
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-describedby', `${id}-message`);
    const text = document.createElement('p');
    text.id = `${id}-message`;
    text.className = 'tw-plus-dialog__message';
    text.textContent = body;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = okLabel;
    frame.body.append(text);
    frame.actions(dialogAction(ok, 'confirm'));
    await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            frame.close();
            dialog.remove();
            if (returnFocus?.isConnected && typeof returnFocus.focus === 'function') returnFocus.focus();
            resolve();
        };
        ok.addEventListener('click', finish);
        dialog.addEventListener('close', finish);
        frame.showModal();
        ok.focus();
    });
}
