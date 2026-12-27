import {findYamlSchema, type YamlSchemaLookup} from './yaml-schema.js';

type Session = {id: string; restore(source: string): string};

type ExternalEditorConfig = {available?: boolean; editor?: string; maxSourceBytes?: number; formats?: readonly string[]};
/** Opens working copies in VSCode for a host application, with the calls of the document editor's port. */
export type ExternalEditorPort = {
    /** Without `formats`, only YAML and JSON are offered. */
    config(): Promise<ExternalEditorConfig>;
    open(input: {source: string; sourceName?: string; format?: string; schema?: unknown}): Promise<{id: string}>;
    reopen(id: string): Promise<unknown>;
    read(id: string): Promise<{source: string}>;
    close(id: string): Promise<unknown>;
};

export type ExternalFileOptions = {
    /** The path from the project folder. */
    path: string;
    extension: string;
    limit: number;
    /** Used instead of the loopback companion. */
    externalEditor?: ExternalEditorPort;
    /** Reads another text file of the project folder; without it, YAML opens without a schema. */
    readProjectText?(path: string): Promise<string>;
};

/** The existing companion serves its authenticated API on the same loopback origin as the Editor. */
function companionPort(browser: Window): ExternalEditorPort | null {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(browser.location.hostname) || browser.location.protocol !== 'http:') return null;
    const prefix = '/__twpe_yaml';
    let token: string;
    const request = async (path: string, method = 'GET', body?: unknown) => {
        const response = await browser.fetch(`${prefix}${path}`, {
            method, credentials: 'same-origin', cache: 'no-store',
            headers: {'X-TWPE-Yaml-Token': token, ...(body ? {'Content-Type': 'application/json'} : {})},
            ...(body ? {body: JSON.stringify(body)} : {})
        });
        if (!response.ok) {
            const {code} = await response.json().catch(() => ({}));
            throw Object.assign(new Error('External editor request failed.'), {code});
        }
        return response.json();
    };
    return {
        async config() {
            const response = await browser.fetch(`${prefix}/config`, {credentials: 'same-origin', cache: 'no-store'});
            const config = response.ok ? await response.json() : {};
            if (typeof config?.token !== 'string') return {available: false};
            token = config.token;
            return config;
        },
        open: input => request('/sessions', 'POST', input),
        reopen: id => request(`/sessions/${id}`, 'POST'),
        read: id => request(`/sessions/${id}`),
        close: id => request(`/sessions/${id}`, 'DELETE')
    };
}

export async function connectExternalFileEditor(browser: Window,
    {path: filePath, extension, limit, externalEditor, readProjectText}: ExternalFileOptions) {
    const port = externalEditor ?? companionPort(browser);
    if (!port) return null;
    let config: ExternalEditorConfig;
    try {
        config = await port.config();
    } catch {return null;}
    if (config?.available !== true || config.editor !== 'VSCode') return null;
    const format = extension === 'json' ? 'json' : ['yaml', 'yml'].includes(extension) ? 'yaml' : 'text';
    if (!(Array.isArray(config.formats) ? config.formats : ['yaml', 'json']).includes(format)) return null;
    const maxBytes = Math.min(limit, Number.isFinite(config.maxSourceBytes) && config.maxSourceBytes! > 0 ? config.maxSourceBytes! : limit);
    let session: Session | undefined;
    let closed = false;
    const checkSource = (source: unknown): string => {
        if (typeof source !== 'string' || new TextEncoder().encode(source).byteLength > maxBytes ||
            /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(source)) throw new Error('Invalid external text.');
        return source;
    };
    const endSession = (id: string) => {void port.close(id).catch(() => {});};
    const end = () => {
        if (session) endSession(session.id);
        session = undefined;
    };
    return {
        get active() {return Boolean(session);},
        /** Resolves to the schema file that could not be used, if the project folder names one. */
        async open(source: string): Promise<string | undefined> {
            if (closed) return;
            if (session) {
                await port.reopen(session.id);
                return;
            }
            const plain: YamlSchemaLookup = {source: checkSource(source), restore: edited => edited};
            const lookup = format === 'yaml' && readProjectText ? await findYamlSchema(filePath, source, readProjectText) : plain;
            if (closed) return;
            let {source: working, restore, schema, failed} = lookup;
            const create = () => port.open(
                {source: checkSource(working), sourceName: filePath.split('/').pop(), format, ...(schema && {schema})});
            let created;
            try {
                created = await create();
            } catch (error) {
                // The companion refuses a schema before it opens anything, so the file can still open without it.
                if (!schema || (error as {code?: unknown}).code !== 'INVALID_SCHEMA') throw error;
                failed = schema.id;
                schema = undefined;
                ({source: working, restore} = plain);
                created = await create();
            }
            if (!/^[a-f0-9]{32}$/u.test(created?.id)) throw new Error('Invalid external editor session.');
            if (closed) {endSession(created.id); return;}
            session = {id: created.id, restore};
            return failed;
        },
        async read() {
            if (closed || !session) throw new Error('No external editor session.');
            const {id, restore} = session;
            const saved = await port.read(id);
            return checkSource(restore(checkSource(saved.source)));
        },
        end,
        close() {closed = true; end();}
    };
}
