/**
 * The questions asked while a host opens or creates project folders, for a host that asks them in its own dialog.
 * The host decides how to ask; the wording belongs to the project folder feature.
 */

const ja = (locale: string | undefined) => /^ja(?:-|$)/i.test(locale || '');

/** How many omitted paths the question lists before it shortens the list. */
const LISTED_PATHS = 6;

/**
 * Asks whether to save a new project folder that leaves out files the project does not refer to.
 * @param paths The files left out, in the order the unpacker reported them.
 */
export function omittedFilesQuestion(locale: string | undefined, paths: readonly string[]) {
    const {message, details} = omittedFilesPrompt(locale, paths);
    return message + '\n\n' + details.join('\n');
}

/** The same question as {@link omittedFilesQuestion}, for the shared dialog: the sentence, and the paths to list. */
export function omittedFilesPrompt(locale: string | undefined, paths: readonly string[]) {
    const details = paths.slice(0, LISTED_PATHS);
    if (paths.length > LISTED_PATHS) details.push('…');
    return ja(locale) ? {
        title: '作品フォルダに保存', confirmLabel: '保存',
        message: '作品から参照されていないファイルは新しいフォルダに入りません。保存しますか？', details
    } : {
        title: 'Save Project Folder', confirmLabel: 'Save',
        message: 'Unreferenced files will be omitted from the new project folder. Save the folder?', details
    };
}

/** Asks whether to replace a project with unsaved changes by the project folder just saved. */
export const openSavedFolderQuestion = (locale: string | undefined) => ja(locale) ?
    '現在の作品に未保存の変更があります。保存済みの作品フォルダを開きますか？' :
    'The current project has unsaved changes. Open the saved project folder?';

/** Asks whether to replace a project with unsaved changes by the project of a repository. */
export const openRepositoryProjectQuestion = (locale: string | undefined) => ja(locale) ?
    '現在の作品に未保存の変更があります。リポジトリの作品を開きますか？' :
    'The current project has unsaved changes. Open the repository\'s project?';
