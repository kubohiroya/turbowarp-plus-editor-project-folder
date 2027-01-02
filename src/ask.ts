// SPDX-License-Identifier: MPL-2.0
import {confirmDialog, createPlusDialog, dialogAction} from '@kubohiroya/turbowarp-plus-editor-windows/dialog';

/** A yes-or-no question for the user, asked in the shared dialog frame in place of `window.confirm`. */
export interface Question {
    title: string;
    message: string;
    confirmLabel: string;
    /** The confirm button deletes or discards something. */
    destructive?: boolean;
    /** Lines listed under the message, such as the paths a question is about. */
    details?: readonly string[];
}

/** Asks `question` and resolves true only when the user chose its confirm button. */
export type Ask = (question: Question) => boolean | Promise<boolean>;

const isJapanese = (locale: string | undefined) => /^ja(?:-|$)/i.test(locale || '');

/** The labels every question shares. */
export const frameLabels = (locale: string | undefined) => isJapanese(locale) ?
    {cancel: 'キャンセル', close: '閉じる'} : {cancel: 'Cancel', close: 'Close'};

/**
 * Asks in the shared Plus dialog frame. Cancel, the × and Esc answer no. A question with `details` lists them under
 * the message; the others are the frame's own confirm dialog.
 */
export function askInDialog(document: Document, locale: string | undefined, question: Question): Promise<boolean> {
    const labels = frameLabels(locale);
    if (!question.details?.length) {
        return confirmDialog(document, {title: question.title, message: question.message, confirmLabel: question.confirmLabel,
            cancelLabel: labels.cancel, closeLabel: labels.close, destructive: question.destructive});
    }
    return new Promise(resolve => {
        let answer = false;
        const frame = createPlusDialog(document, {title: question.title, closeLabel: labels.close, size: 'small'});
        const message = document.createElement('p');
        message.className = 'tw-plus-dialog__message';
        message.textContent = question.message;
        const list = document.createElement('ul');
        list.dataset.questionDetails = '';
        for (const line of question.details!) {
            const item = document.createElement('li');
            item.textContent = line;
            list.append(item);
        }
        const button = (label: string, action: 'cancel' | 'confirm' | 'delete') => {
            const element = document.createElement('button');
            element.type = 'button';
            element.textContent = label;
            return dialogAction(element, action);
        };
        const cancel = button(labels.cancel, 'cancel');
        const confirm = button(question.confirmLabel, question.destructive ? 'delete' : 'confirm');
        cancel.addEventListener('click', () => frame.close());
        confirm.addEventListener('click', () => {
            answer = true;
            frame.close();
        });
        frame.body.append(message, list);
        frame.actions(cancel, confirm);
        frame.dialog.addEventListener('close', () => {
            frame.dialog.remove();
            resolve(answer);
        }, {once: true});
        frame.showModal();
        cancel.focus();
    });
}

/** Asks with `ask` when the host gave one, and otherwise in the shared dialog in `locale`. */
export const asker = (document: Document, ask?: Ask) => async (locale: string | undefined, question: Question) =>
    Boolean(await (ask ? ask(question) : askInDialog(document, locale, question)));
