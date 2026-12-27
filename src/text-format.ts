import type {Options, Plugin} from 'prettier';

type Formatter = {parser: string; plugins: () => Promise<unknown>[]};

// Each parser is its own chunk, read only when a file of its kind is first formatted.
const babel = () => import('prettier/plugins/babel');
const estree = () => import('prettier/plugins/estree');
const postcss = () => import('prettier/plugins/postcss');
const script: Formatter = {parser: 'babel', plugins: () => [babel(), estree()]};
const typescript: Formatter = {parser: 'typescript', plugins: () => [import('prettier/plugins/typescript'), estree()]};
const markdown: Formatter = {parser: 'markdown', plugins: () => [import('prettier/plugins/markdown')]};
const html: Formatter = {parser: 'html', plugins: () => [import('prettier/plugins/html'), postcss(), babel(), estree()]};
const yaml: Formatter = {parser: 'yaml', plugins: () => [import('prettier/plugins/yaml')]};
const formatters: Record<string, Formatter | undefined> = {
    js: script, mjs: script, cjs: script, jsx: script,
    ts: typescript, mts: typescript, cts: typescript, tsx: typescript,
    // Breaks lines as JSON.stringify does, which is how project folders are saved.
    json: {parser: 'json-stringify', plugins: () => [babel(), estree()]},
    jsonc: {parser: 'jsonc', plugins: () => [babel(), estree()]},
    yaml, yml: yaml, md: markdown, markdown, html, htm: html,
    css: {parser: 'css', plugins: () => [postcss()]}
};

export const canFormat = (extension: string) => Object.hasOwn(formatters, extension);

/** Reads the formatter for a kind of file; the function it resolves with rejects when the text has a syntax error. */
export async function loadFormatter(extension: string) {
    const {parser, plugins} = formatters[extension]!;
    const [{format}, ...loaded] = await Promise.all([import('prettier/standalone'), ...plugins()]);
    // Bundlers differ in whether a CommonJS-style default is unwrapped.
    const modules = loaded.map(module => (module as {default?: Plugin}).default ?? module as Plugin);
    return async (source: string, indent: string) => {
        const options: Options = {parser, plugins: modules, endOfLine: 'lf', useTabs: indent === '\t',
            // In Markdown the width also decides how lists are laid out, so it keeps Prettier's own.
            ...(indent === '\t' || parser === 'markdown' ? {} : {tabWidth: indent.length})};
        try {
            return await format(source, options);
        } catch (error) {
            // A .json file with comments, such as tsconfig.json, is not strict JSON.
            if (parser !== 'json-stringify') throw error;
            return format(source, {...options, parser: 'json'});
        }
    };
}
