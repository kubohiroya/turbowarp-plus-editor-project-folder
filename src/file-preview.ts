import highlight from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

export interface FilePreviewRequest {
    reference: {providerId: string; documentId: string};
    filename: string;
    title: string;
    transient: true;
    mount(element: HTMLElement, close: () => void): {requestClose(): void; dispose(): void};
}

const highlighter = highlight.newInstance();
for (const [language, definition] of Object.entries({bash, css, javascript, json, markdown, python, typescript, xml, yaml})) {
    highlighter.registerLanguage(language, definition);
}

const mimeTypes = new Map(Object.entries({
    apng: 'image/apng', avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', ico: 'image/x-icon',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp',
    aac: 'audio/aac', aif: 'audio/aiff', aiff: 'audio/aiff', flac: 'audio/flac', m4a: 'audio/mp4',
    mp3: 'audio/mpeg', oga: 'audio/ogg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
    m4v: 'video/mp4', mov: 'video/quicktime', mp4: 'video/mp4', ogv: 'video/ogg', webm: 'video/webm'
}));
const textLimit = 4 * 1024 * 1024;
const highlightLimit = 256 * 1024;
const decoder = new TextDecoder('utf-8', {fatal: true});

const styles = `
.twpf-preview{box-sizing:border-box;height:100%;overflow:auto;padding:1rem;color:var(--text-primary,inherit);
background:var(--ui-primary,transparent)}
.twpf-preview pre{margin:0;font:0.875rem/1.55 monospace;tab-size:4}
.twpf-preview img,.twpf-preview video{display:block;max-width:100%;max-height:100%;margin:auto;object-fit:contain}
.twpf-preview audio{width:min(100%,32rem)}
.twpf-preview .hljs-comment,.twpf-preview .hljs-quote{color:light-dark(#586576,#a6b0bc)}
.twpf-preview .hljs-keyword,.twpf-preview .hljs-meta,.twpf-preview .hljs-literal{color:light-dark(#80359b,#dda7ef)}
.twpf-preview .hljs-string,.twpf-preview .hljs-regexp{color:light-dark(#1b6c45,#9ddaac)}
.twpf-preview .hljs-attr,.twpf-preview .hljs-name,.twpf-preview .hljs-attribute,.twpf-preview .hljs-section{color:light-dark(#145e97,#99cfff)}
.twpf-preview .hljs-number,.twpf-preview .hljs-built_in,.twpf-preview .hljs-variable{color:light-dark(#8d440e,#f0b28a)}
`;

const messages = {
    en: {
        loading: 'Loading file…', failed: 'This file could not be read.',
        unsupported: 'This file cannot be previewed.', mediaError: 'This media could not be opened.',
        large: 'This text file is too large to preview (4 MiB limit).'
    },
    ja: {
        loading: 'ファイルを読み込んでいます…', failed: 'このファイルを読み込めません。',
        unsupported: 'このファイルはプレビューできません。', mediaError: 'このメディアを開けません。',
        large: 'このテキストファイルはプレビューの上限（4 MiB）を超えています。'
    }
};

async function fileAt(directory: FileSystemDirectoryHandle, path: string): Promise<FileSystemFileHandle> {
    const parts = path.split('/');
    const name = parts.pop()!;
    for (const part of parts) directory = await directory.getDirectoryHandle(part);
    return directory.getFileHandle(name);
}

export function createFilePreview(directory: FileSystemDirectoryHandle, documentId: string,
    {name, path}: {name: string; path: string}, locale: string): FilePreviewRequest {
    return {
        reference: {providerId: 'turbowarp-plus-project-folder', documentId},
        filename: name,
        title: name,
        transient: true,
        mount(element, close) {
            const message = locale.toLowerCase().startsWith('ja') ? messages.ja : messages.en;
            const {ownerDocument: document} = element;
            const panel = document.createElement('div');
            panel.className = 'twpf-preview';
            const style = document.createElement('style');
            style.textContent = styles;
            const status = document.createElement('p');
            status.setAttribute('role', 'status');
            status.textContent = message.loading;
            panel.append(style, status);
            element.append(panel);
            let disposed = false;
            let url: string | undefined;
            let media: HTMLMediaElement | undefined;

            const show = (node: HTMLElement) => status.replaceWith(node);
            const load = async () => {
                const file = await (await fileAt(directory, path)).getFile();
                if (disposed) return;
                const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
                const mime = mimeTypes.get(extension) ?? file.type;
                const kind = mime.split('/')[0];
                if (kind === 'image' || kind === 'audio' || kind === 'video') {
                    url = URL.createObjectURL(mime === file.type ? file : file.slice(0, file.size, mime));
                    const view = document.createElement(kind === 'image' ? 'img' : kind);
                    view.addEventListener('error', () => {
                        status.textContent = message.mediaError;
                        view.replaceWith(status);
                    }, {once: true});
                    if (view.tagName === 'IMG') {
                        // An SVG loaded through an img cannot run scripts in the editor.
                        (view as HTMLImageElement).alt = name;
                    } else {
                        media = view as HTMLMediaElement;
                        media.controls = true;
                        media.preload = 'metadata';
                        media.setAttribute('aria-label', name);
                    }
                    view.src = url;
                    show(view);
                    return;
                }
                if (file.size > textLimit) {
                    status.textContent = message.large;
                    return;
                }
                const bytes = await file.arrayBuffer();
                if (disposed) return;
                let content: string;
                try {
                    content = decoder.decode(bytes);
                } catch {
                    status.textContent = message.unsupported;
                    return;
                }
                if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(content)) {
                    status.textContent = message.unsupported;
                    return;
                }
                const pre = document.createElement('pre');
                pre.tabIndex = 0;
                pre.setAttribute('aria-label', name);
                const code = document.createElement('code');
                const language = extension === 'mjs' || extension === 'cjs' ? 'javascript' :
                    extension === 'mts' || extension === 'cts' ? 'typescript' : extension;
                if (file.size <= highlightLimit && highlighter.getLanguage(language)) {
                    code.innerHTML = highlighter.highlight(content, {language, ignoreIllegals: true}).value;
                } else {
                    code.textContent = content;
                }
                pre.append(code);
                show(pre);
            };
            void load().catch(() => {if (!disposed) status.textContent = message.failed;});
            return {
                requestClose: close,
                dispose() {
                    disposed = true;
                    media?.pause();
                    if (url) URL.revokeObjectURL(url);
                    panel.remove();
                }
            };
        }
    };
}
