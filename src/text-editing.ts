import {closeBrackets, closeBracketsKeymap} from '@codemirror/autocomplete';
import {indentWithTab} from '@codemirror/commands';
import {bracketMatching, codeFolding, foldGutter, foldKeymap, indentOnInput, indentUnit} from '@codemirror/language';
import {highlightSelectionMatches, search, searchKeymap} from '@codemirror/search';
import {EditorState} from '@codemirror/state';
import type {Extension} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';

/** The texts CodeMirror shows or announces, by its own English phrases. */
const japanese = {
    Find: '検索', Replace: '置換後の文字列', next: '次へ', previous: '前へ', all: 'すべて選択',
    'match case': '大文字と小文字を区別', regexp: '正規表現', 'by word': '単語単位',
    replace: '置換', 'replace all': 'すべて置換', close: '検索を閉じる',
    'Go to line': '行へ移動', go: '移動',
    'current match': '現在の一致', 'on line': '行',
    'replaced match on line $': '$ 行目を置換しました', 'replaced $ matches': '$ 件を置換しました',
    'Fold line': '折りたたむ', 'Unfold line': '展開', 'folded code': '折りたたんだコード', unfold: '展開',
    'Folded lines': '折りたたんだ行', 'Unfolded lines': '展開した行', to: '～'
};

/** The file's own indentation, from its first indented line, so that Tab and Enter follow it. */
export const detectIndentUnit = (content: string, extension: string) =>
    /^(?:\t| {2,8}(?=\S))/mu.exec(content)?.[0] ?? (extension === 'py' ? '    ' : '  ');

/** Search and replace, brackets, indentation and folding for the editable view of a text file. */
export const textEditing = (content: string, extension: string, locale: string): Extension => [
    locale.toLowerCase().startsWith('ja') ? EditorState.phrases.of(japanese) : [],
    search({top: true}), highlightSelectionMatches(), EditorState.allowMultipleSelections.of(true),
    bracketMatching(), closeBrackets(),
    indentUnit.of(detectIndentUnit(content, extension)), indentOnInput(),
    codeFolding(), foldGutter(),
    // CodeMirror names the × of the search panel for screen readers only.
    EditorView.updateListener.of(({view}) => {
        const close = view.dom.querySelector<HTMLButtonElement>('.cm-search [name=close]');
        if (close && !close.title) close.title = view.state.phrase('close');
    }),
    keymap.of([...closeBracketsKeymap, ...searchKeymap, ...foldKeymap, indentWithTab])
];
