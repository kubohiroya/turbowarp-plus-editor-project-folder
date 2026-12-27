/** The JSON Schema a project folder names for a YAML file, in the way VSCode's YAML extension reads it. */

type JsonObject = Record<string, unknown>;
export type InlineSchema = {id: string; schema: JsonObject};
export type YamlSchemaLookup = {
    /** The text for the working copy. */
    source: string;
    schema?: InlineSchema;
    /** The schema or settings file that was named but could not be read. */
    failed?: string;
    /** Puts the comment's own schema path back into the edited working copy. */
    restore(edited: string): string;
};

const settingsPath = '.vscode/settings.json';
/** Where the companion writes the schema, seen from the working copy. */
const workingSchema = './.twpe/schema.json';
// The limits of the document packages, which refuse a larger schema.
const maxSchemaBytes = 1024 * 1024;
const maxSchemaDepth = 64;
const maxSchemaNodes = 100000;
const schemaComment = /^([^\S\r\n]*#[^\S\r\n]+yaml-language-server[^\S\r\n]*:[^\r\n]*?\$schema=)(\S+)/mu;
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
// Two letters or more, so that a Windows drive is not taken for a scheme.
const isURL = (reference: string) => /^[a-z][a-z\d+.-]+:/iu.test(reference);

function withinLimits(schema: JsonObject): boolean {
    let nodes = 0;
    const visit = (value: unknown, depth: number): boolean => ++nodes <= maxSchemaNodes && depth <= maxSchemaDepth &&
        (typeof value !== 'object' || value === null || Object.values(value).every(child => visit(child, depth + 1)));
    return visit(schema, 0);
}

/** Settings files may hold comments and trailing commas. Strings are matched first, so their content is kept. */
export function parseSettings(text: string): unknown {
    const keepStrings = (match: string) => match.startsWith('"') ? match : ' ';
    return JSON.parse(text.replace(/^\uFEFF/u, '')
        .replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//gu, keepStrings)
        .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/gu, keepStrings));
}

/** A path inside the project folder, or null when the reference leaves it. */
function resolvePath(base: string, reference: string): string | null {
    if (/^(?:[/\\]|[a-z]:)/iu.test(reference)) return null;
    const parts = base.split('/').filter(Boolean);
    for (const part of reference.split('/')) {
        if (part === '..') {
            if (!parts.length) return null;
            parts.pop();
        } else if (part && part !== '.') parts.push(part);
    }
    return parts.join('/');
}

function globExpression(glob: string): RegExp {
    let braces = 0;
    const body = glob.replace(/^\.?\//u, '').replace(/\*\*\/|\*+|[?{},]|[\\^$+.()|[\]]/gu, token => {
        switch (token) {
        case '**/': return '(?:[^/]+/)*';
        case '**': return '.*';
        case '?': return '[^/]';
        case '{': braces++; return '(?:';
        case '}': if (!braces) return '\\}'; braces--; return ')';
        case ',': return braces ? '|' : ',';
        default: return token.startsWith('*') ? '[^/]*' : `\\${token}`;
        }
    }) + ')'.repeat(braces);
    return new RegExp(`^(?:[^/]+/)*(?:${body})$`, 'u');
}

/** As in the YAML extension: a pattern matches at any depth, "!" excludes, and the last matching pattern decides. */
export function matchesPatterns(path: string, patterns: unknown): boolean {
    let matched = false;
    for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
        if (typeof pattern !== 'string') continue;
        const excluded = pattern.startsWith('!');
        if (globExpression(excluded ? pattern.slice(1) : pattern).test(path)) matched = !excluded;
    }
    return matched;
}

/**
 * The schema comes from the file's `# yaml-language-server: $schema=` comment, or from `yaml.schemas` in
 * `.vscode/settings.json`. Only files inside the project folder are read; a URL is left for VSCode to fetch.
 */
export async function findYamlSchema(path: string, source: string,
    readText: (path: string) => Promise<string>): Promise<YamlSchemaLookup> {
    const unchanged = {source, restore: (edited: string) => edited};
    let base = path.split('/').slice(0, -1).join('/');
    const commented = schemaComment.exec(source)?.[2];
    let reference = commented;
    if (reference === undefined) {
        base = '';
        let text: string;
        try {
            text = await readText(settingsPath);
        } catch {
            return unchanged; // Most folders have no VSCode settings.
        }
        try {
            const settings = parseSettings(text);
            const schemas = isObject(settings) ? settings['yaml.schemas'] : undefined;
            if (isObject(schemas)) reference = Object.keys(schemas).find(key => matchesPatterns(path, schemas[key]));
        } catch {
            return {...unchanged, failed: settingsPath};
        }
        if (reference === undefined) return unchanged;
    }
    if (isURL(reference)) return {...unchanged, schema: {id: reference, schema: {$ref: reference}}};
    try {
        const file = resolvePath(base, reference);
        if (!file) throw new Error('The schema is outside the project folder.');
        const text = await readText(file);
        const schema: unknown = JSON.parse(text.replace(/^\uFEFF/u, ''));
        if (!isObject(schema) || !withinLimits(schema) || new TextEncoder().encode(JSON.stringify({id: file, schema})).byteLength > maxSchemaBytes) {
            throw new Error('The schema is not a JSON object within the size limit.');
        }
        const found = {id: file, schema};
        if (commented === undefined) return {...unchanged, schema: found};
        // The comment wins over VSCode's settings, but its path does not exist beside the working copy.
        return {
            source: source.replace(schemaComment, (_match, lead: string) => lead + workingSchema),
            schema: found,
            restore: edited => edited.replace(schemaComment, (match, lead: string, current: string) =>
                current === workingSchema ? lead + commented : match)
        };
    } catch {
        return {...unchanged, failed: reference};
    }
}
