import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import {chromium, expect} from '@playwright/test';
import {build} from 'vite';

// localhost is a secure context, which the File System Access API needs. Playwright answers every request.
const origin = 'http://localhost:41016';
const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32);
const asset = (id, name, format) => ({name, assetId: id, md5ext: `${id}.${format}`, dataFormat: format});
const project = {targets: [
    {isStage: true, name: 'Stage', costumes: [asset(a, 'backdrop1', 'svg')], sounds: []},
    {isStage: false, name: 'Cat', costumes: [asset(a, 'cat-a', 'svg'), asset(b, 'cat-b', 'png')], sounds: [asset(c, 'Meow', 'wav')]}
]};
const manifest = {formatVersion: 1, project: 'project.source.json', embeddedExtensions: 'embedded-extensions.json',
    assetsDirectory: 'assets', archiveEntries: ['project.json', `${a}.svg`, `${b}.png`, `${c}.wav`]};

// A cat face, so the screenshot shows what a costume thumbnail looks like.
const costumeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
<path d="M8 6l10 9h12l10-9v20a16 16 0 0 1-32 0z" fill="#ffab19" stroke="#c77b00" stroke-width="2"/>
<circle cx="18" cy="26" r="3" fill="#333"/><circle cx="30" cy="26" r="3" fill="#333"/>
<path d="M21 33q3 3 6 0" fill="none" stroke="#333" stroke-width="2"/></svg>`;

// A small RGBA PNG: a blue disc on a transparent background.
function discPng(size) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 8; // bit depth
    header[9] = 6; // RGBA
    const rows = [];
    for (let y = 0; y < size; y++) {
        const row = Buffer.alloc(1 + size * 4);
        for (let x = 0; x < size; x++) {
            const inside = (x - size / 2 + 0.5) ** 2 + (y - size / 2 + 0.5) ** 2 < (size / 2 - 1) ** 2;
            if (inside) row.set([76, 151, 255, 255], 1 + x * 4);
        }
        rows.push(row);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
// Over the explorer's 2 MiB thumbnail limit; its content is never read.
const largeImage = Buffer.alloc(2 * 1024 * 1024 + 1);

async function bundleHarness(t) {
    const out = await mkdtemp(path.join(tmpdir(), 'twpf-explorer-harness-'));
    t.after(() => rm(out, {recursive: true, force: true}));
    await build({
        configFile: false, logLevel: 'silent', root: fileURLToPath(new URL('..', import.meta.url)),
        // Development React reports invalid props and other warnings to the console, which the tests reject.
        define: {'process.env.NODE_ENV': '"development"'},
        build: {outDir: out, emptyOutDir: false, minify: false, target: 'es2020', write: true,
            rolldownOptions: {input: fileURLToPath(new URL('./explorer-page.js', import.meta.url)),
                output: {entryFileNames: 'harness.js', format: 'es'}}}
    });
    return readFile(path.join(out, 'harness.js'));
}

async function makeFolder(t) {
    const folder = await mkdtemp(path.join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'twpf-explorer-'));
    t.after(() => rm(folder, {recursive: true, force: true}));
    const write = (name, value) => writeFile(path.join(folder, name), typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    for (const name of ['assets', 'docs', 'extensions', '.git', '.tw-plus']) await mkdir(path.join(folder, name));
    await write('project.source.json', project);
    await write('sb3-source.json', manifest);
    await write('embedded-extensions.json', {formatVersion: 1, extensions: []});
    await write('README.md', '# Cat\n');
    await write('.gitignore', 'node_modules\n');
    await write('.git/HEAD', 'ref: refs/heads/main\n');
    await write('.tw-plus/workspace.json', {version: 1, savedAt: 1, slices: {}});
    await write('docs/notes.txt', 'notes\n');
    await write('docs/scan.png', largeImage);
    await write('extensions/hello.js', 'export default class {}\n');
    await write(`assets/${a}.svg`, costumeSvg);
    await write(`assets/${b}.png`, discPng(32));
    await write(`assets/${c}.wav`, 'RIFF');
    return folder;
}

let harness;
async function open(t, {withFolder = true} = {}) {
    harness ??= await bundleHarness(t);
    const browser = await chromium.launch({headless: true});
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {if (['error', 'warning'].includes(message.type())) errors.push(message.text());});
    t.after(() => assert.deepEqual(errors, []));
    await page.route(`${origin}/**`, route => new URL(route.request().url()).pathname === '/harness.js' ?
        route.fulfill({body: harness, contentType: 'text/javascript'}) :
        route.fulfill({body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/harness.js"></script>',
            contentType: 'text/html'}));
    // The directory picker cannot be scripted, so the folder is dropped on the page and kept as a handle.
    await page.addInitScript(() => {
        for (const type of ['dragenter', 'dragover', 'drop']) {
            window.addEventListener(type, async event => {
                if (!event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                if (type === 'drop') window.droppedDirectory = await event.dataTransfer.items[0].getAsFileSystemHandle();
            }, {capture: true});
        }
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => typeof window.renderExplorer === 'function');
    if (withFolder) {
        const folder = await makeFolder(t);
        const cdp = await page.context().newCDPSession(page);
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await cdp.send('Input.dispatchDragEvent', {type, x: 10, y: 10, data: {items: [], files: [folder], dragOperationsMask: 1}});
        }
        await page.waitForFunction(() => window.droppedDirectory?.kind === 'directory');
    }
    return page;
}

test('renames files and folders without losing contents, and deletes only after confirmation', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderWritableExplorer());

    const row = entry => page.locator(`[data-path="${entry}"]`);
    const inspect = entry => page.evaluate(async entry => {
        const parts = entry.split('/');
        let directory = await navigator.storage.getDirectory();
        try {
            for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
            for await (const handle of directory.values()) {
                if (handle.name !== parts.at(-1)) continue;
                return handle.kind === 'directory' ? {kind: 'directory'} :
                    {kind: 'file', contents: await (await handle.getFile()).text()};
            }
            return null;
        } catch (error) {
            if (error.name === 'NotFoundError') return null;
            throw error;
        }
    }, entry);
    const file = {kind: 'file', contents: 'notes\0data'};
    const rename = async (entry, name) => {
        await row(entry).click({button: 'right'});
        await page.getByRole('menuitem', {name: '名前を変更…', exact: true}).click();
        const dialog = page.getByRole('dialog', {name: '名前を変更', exact: true});
        const input = dialog.getByRole('textbox', {name: '新しい名前', exact: true});
        await expect(input).toHaveValue(entry.split('/').at(-1));
        await input.fill(name);
        await dialog.getByRole('button', {name: '名前を変更', exact: true}).click();
        await expect(dialog).toBeHidden();
        await expect(row(entry)).toHaveCount(0);
    };

    await row('source').click();
    await rename('source/note.txt', 'renamed.txt');
    await expect(row('source/renamed.txt')).toBeVisible();
    assert.equal(await inspect('source/note.txt'), null);
    assert.deepEqual(await inspect('source/renamed.txt'), file);

    await rename('source', 'archive');
    await expect(row('archive')).toBeVisible();
    assert.equal(await inspect('source'), null);
    assert.deepEqual(await inspect('archive/renamed.txt'), file);
    assert.deepEqual(await inspect('archive/empty'), {kind: 'directory'});
    if (!await row('archive/renamed.txt').count()) await row('archive').click();
    await expect(row('archive/renamed.txt')).toBeVisible();

    const askToDelete = async () => {
        await row('archive/renamed.txt').click({button: 'right'});
        await page.getByRole('menuitem', {name: '削除…', exact: true}).click();
        const dialog = page.getByRole('dialog', {name: '削除', exact: true});
        await expect(dialog.getByText('「renamed.txt」を削除しますか？', {exact: true})).toBeVisible();
        await expect(dialog).toHaveClass(/tw-plus-dialog/);
        await expect(dialog.getByRole('button', {name: '閉じる', exact: true})).toHaveText('');
        await expect(dialog.locator('[data-dialog-action]')).toHaveText(['キャンセル', '削除']);
        assert.deepEqual(await inspect('archive/renamed.txt'), file);
        return dialog;
    };
    const escaped = await askToDelete();
    await page.keyboard.press('Escape');
    await expect(escaped).toBeHidden();
    assert.deepEqual(await inspect('archive/renamed.txt'), file);

    const canceled = await askToDelete();
    await canceled.getByRole('button', {name: 'キャンセル', exact: true}).click();
    await expect(canceled).toBeHidden();
    await expect(row('archive/renamed.txt')).toBeVisible();
    assert.deepEqual(await inspect('archive/renamed.txt'), file);

    const confirmed = await askToDelete();
    await confirmed.getByRole('button', {name: '削除', exact: true}).click();
    await expect(confirmed).toBeHidden();
    await expect(row('archive/renamed.txt')).toHaveCount(0);
    assert.equal(await inspect('archive/renamed.txt'), null);
    assert.deepEqual(await inspect('archive/empty'), {kind: 'directory'});
});

test('creates folders and moves files and folder trees with drag feedback', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(async () => {
        const setDragImage = DataTransfer.prototype.setDragImage;
        DataTransfer.prototype.setDragImage = function (image, x, y) {
            window.dragPreview = {name: image.textContent, icon: image.querySelector('[data-icon]')?.dataset.icon};
            setDragImage.call(this, image, x, y);
        };
        await window.renderWritableExplorer();
    });
    const row = path => page.locator(`[data-path="${path}"]`);
    const unavailable = page.locator('[data-move-unavailable]');
    const active = page.locator('[data-move-active]');
    const createFolder = async name => {
        await row('destination').click({button: 'right'});
        await page.getByRole('menuitem', {name: '新規フォルダを作成'}).click();
        const dialog = page.getByRole('dialog', {name: '新規フォルダを作成'});
        await dialog.getByRole('textbox', {name: 'フォルダ名'}).fill(name);
        await dialog.getByRole('button', {name: '新規フォルダを作成'}).click();
    };
    await createFolder('整理');
    await expect(row('destination/整理')).toBeVisible();
    await createFolder('整理');
    await expect(page.getByRole('alert')).toContainText('同じ名前のファイルまたはフォルダがあります。');
    await row('source').click();
    await expect(row('source/note.txt')).toBeVisible();

    const center = async item => {
        const box = await row(item).boundingBox();
        assert.ok(box);
        return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const startDrag = async item => {
        const [x, y] = await center(item);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 12, y, {steps: 4});
        await expect(row(item)).toHaveAttribute('data-move-unavailable', '');
    };
    const hover = async item => {
        const [x, y] = await center(item);
        await page.mouse.move(x, y);
        await page.mouse.move(x + 1, y);
    };

    await startDrag('source');
    assert.deepEqual(await page.evaluate(() => window.dragPreview), {name: 'source', icon: 'folder-open'});
    await expect(row('source/empty')).toHaveAttribute('data-move-unavailable', '');
    await expect(row('collision')).toHaveAttribute('data-move-unavailable', '');
    await expect(row('destination')).not.toHaveAttribute('data-move-unavailable', '');
    await hover('source/empty');
    await expect(active).toHaveCount(0);
    await hover('destination');
    await expect(row('destination')).toHaveAttribute('data-move-active', '');
    await expect(row('destination').locator('.twpf-explorer-name')).toHaveCSS('font-weight', '700');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(unavailable).toHaveCount(0);
    await expect(row('source/note.txt')).toBeVisible();

    await startDrag('source/note.txt');
    assert.deepEqual(await page.evaluate(() => window.dragPreview), {name: 'note.txt', icon: 'text'});
    await expect(row('source')).toHaveAttribute('data-move-unavailable', '');
    await expect(row('collision')).toHaveAttribute('data-move-unavailable', '');
    await expect(row('destination/整理')).not.toHaveAttribute('data-move-unavailable', '');
    await hover('destination/整理');
    await expect(row('destination/整理')).toHaveAttribute('data-move-active', '');
    await page.mouse.up();
    await expect(row('destination/整理/note.txt')).toBeVisible();
    await expect(row('source/note.txt')).toHaveCount(0);
    await expect(unavailable).toHaveCount(0);

    await startDrag('source');
    await expect(row('destination')).not.toHaveAttribute('data-move-unavailable', '');
    await hover('destination');
    await page.mouse.up();
    await expect(row('destination/source')).toBeVisible();
    await expect(row('source')).toHaveCount(0);
    await row('destination/source').click();
    await expect(row('destination/source/empty')).toBeVisible();
    assert.equal(await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const destination = await root.getDirectoryHandle('destination');
        const created = await destination.getDirectoryHandle('整理');
        return (await (await created.getFileHandle('note.txt')).getFile()).text();
    }), 'notes\0data');
});

test('creates files that open in their kind of program', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderWritableExplorer());
    const row = path => page.locator(`[data-path="${path}"]`);
    const create = async (menu, kind, name) => {
        await menu();
        await page.getByRole('menuitem', {name: '新規ファイルを作成…', exact: true}).click();
        const dialog = page.getByRole('dialog', {name: '新規ファイルを作成', exact: true});
        await dialog.getByRole('combobox', {name: '種類'}).selectOption(kind);
        await dialog.getByRole('textbox', {name: 'ファイル名'}).fill(name);
        await dialog.getByRole('button', {name: '作成', exact: true}).click();
        await expect(dialog).toBeHidden();
    };
    const inFolder = () => row('destination').click({button: 'right'});
    await expect(row('destination')).toBeVisible();
    for (const kind of ['md', 'json', 'svg', 'png', 'wav']) {
        await create(inFolder, kind, 'new');
        await expect(row(`destination/new.${kind}`)).toBeVisible();
    }
    await create(inFolder, 'txt', 'typed.TXT');
    await expect(row('destination/typed.TXT')).toBeVisible();
    // A file row creates beside the file, and the empty area in the folder itself.
    await create(() => row('destination/new.md').click({button: 'right'}), '', 'data.csv');
    await expect(row('destination/data.csv')).toBeVisible();
    await page.evaluate(() => {
        const root = document.getElementById('root');
        root.style.height = '700px';
        root.firstElementChild.style.height = '100%';
    });
    await create(() => page.locator('.twpf-explorer-drop').click({button: 'right', position: {x: 200, y: 600}}), 'html', 'index');
    await expect(row('index.html')).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.opened.map(entry => entry.path)), ['destination/new.md', 'destination/new.json',
        'destination/new.svg', 'destination/new.png', 'destination/new.wav', 'destination/typed.TXT', 'destination/data.csv', 'index.html']);
    assert.deepEqual(await page.evaluate(async () => {
        const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('destination');
        const file = async name => (await directory.getFileHandle(name)).getFile();
        const bitmap = await createImageBitmap(await file('new.png'));
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([await file('new.svg')], {type: 'image/svg+xml'}));
        await image.decode();
        const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await (await file('new.wav')).arrayBuffer());
        return {json: JSON.parse(await (await file('new.json')).text()), png: [bitmap.width, bitmap.height],
            svg: [image.width, image.height], wav: audio.duration};
    }), {json: {}, png: [480, 360], svg: [480, 360], wav: 1});
    await create(inFolder, 'md', 'new');
    await expect(page.getByRole('alert')).toContainText('同じ名前のファイルまたはフォルダがあります。');
});

test('copies, cuts and pastes with the keys, the menu and the computer without reaching the page', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderWritableExplorer());
    await page.evaluate(() => {
        window.leaked = [];
        for (const type of ['keydown', 'copy', 'cut', 'paste']) document.addEventListener(type, event => {
            if (type !== 'keydown' || ['c', 'x', 'v', 'Delete', 'F2'].includes(event.key)) window.leaked.push(event.key ?? type);
        });
    });
    const row = path => page.locator(`[data-path="${path}"]`);
    const text = path => page.evaluate(async path => {
        const parts = path.split('/');
        let directory = await navigator.storage.getDirectory();
        for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
        return (await (await directory.getFileHandle(parts.at(-1))).getFile()).text();
    }, path);
    await row('source').click();
    await row('source/note.txt').press('ControlOrMeta+c');
    await row('source/note.txt').press('ControlOrMeta+v');
    await expect(row('source/note (2).txt')).toBeVisible();
    assert.equal(await text('source/note (2).txt'), 'notes\0data');
    await row('source/note (2).txt').press('ControlOrMeta+x');
    await expect(row('source/note (2).txt')).toHaveAttribute('data-cut', '');
    await row('destination').press('ControlOrMeta+v');
    await expect(row('destination/note (2).txt')).toBeVisible();
    await expect(row('source/note (2).txt')).toHaveCount(0);

    await row('source').click({button: 'right'});
    await page.getByRole('menuitem', {name: 'コピー', exact: true}).click();
    await row('destination').click({button: 'right'});
    await page.getByRole('menuitem', {name: '貼り付け', exact: true}).click();
    await expect(row('destination/source')).toBeVisible();
    assert.equal(await text('destination/source/note.txt'), 'notes\0data');
    // The same entry is what the keys paste, too.
    await row('collision').press('ControlOrMeta+v');
    await expect(row('collision/source (2)')).toBeVisible();
    await row('source/empty').press('ControlOrMeta+v');
    await expect(page.getByRole('alert')).toContainText('このフォルダには移動できません。');

    // Files copied in another app win over the entry copied here before.
    await row('destination').evaluate(node => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File(['outside'], 'outside.txt'));
        node.dispatchEvent(new ClipboardEvent('paste', {clipboardData, bubbles: true, cancelable: true}));
    });
    await expect(row('destination/outside.txt')).toBeVisible();
    assert.equal(await text('destination/outside.txt'), 'outside');

    await row('destination/outside.txt').press('F2');
    await page.getByRole('dialog', {name: '名前を変更', exact: true}).getByRole('button', {name: 'キャンセル'}).click();
    await row('destination/outside.txt').press('Delete');
    await page.getByRole('dialog', {name: '削除', exact: true}).getByRole('button', {name: '削除', exact: true}).click();
    await expect(row('destination/outside.txt')).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => window.leaked), []);
});

test('gives files to the computer by dragging, exporting and opening', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderWritableExplorer());
    const row = path => page.locator(`[data-path="${path}"]`);
    await row('source').click();
    const note = row('source/note.txt');
    const menu = async name => {
        await note.click({button: 'right'});
        await page.getByRole('menuitem', {name, exact: true}).click();
    };
    const [download] = await Promise.all([page.waitForEvent('download'), menu('コンピューターに書き出す…')]);
    assert.equal(download.suggestedFilename(), 'note.txt');
    assert.equal(await readFile(await download.path(), 'utf8'), 'notes\0data');
    await menu('既定のアプリで開く');
    await expect.poll(() => page.evaluate(() => window.openedInSystem)).toEqual([{path: 'source/note.txt', size: 10}]);
    await expect(page.getByRole('alert')).toHaveCount(0);

    await page.evaluate(() => document.addEventListener('dragstart', event => {
        window.dragged = event.dataTransfer.getData('DownloadURL');
    }));
    const box = await note.boundingBox();
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await page.mouse.down();
    // Chromium reads the file while the button is held, before the pointer has moved far enough to drag.
    await page.waitForTimeout(100);
    await page.mouse.move(box.x + 60, box.y + box.height / 2, {steps: 4});
    await expect.poll(() => page.evaluate(() => window.dragged)).toMatch(/^text\/plain:note\.txt:blob:/u);
    assert.equal(await page.evaluate(async () => (await fetch(window.dragged.slice('text/plain:note.txt:'.length))).text()), 'notes\0data');
    await page.mouse.up();

    await page.evaluate(async () => {
        const outside = await (await navigator.storage.getDirectory()).getDirectoryHandle('outside', {create: true});
        window.showDirectoryPicker = async () => outside;
    });
    await row('source').click({button: 'right'});
    await page.getByRole('menuitem', {name: 'コンピューターに書き出す…', exact: true}).click();
    await expect.poll(() => page.evaluate(async () => {
        try {
            const outside = await (await navigator.storage.getDirectory()).getDirectoryHandle('outside');
            const source = await outside.getDirectoryHandle('source');
            return (await (await source.getFileHandle('note.txt')).getFile()).text();
        } catch {return null;}
    })).toBe('notes\0data');
});

test('keeps a failure in sight below a list longer than its panel', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(async () => {
        const directory = await navigator.storage.getDirectory();
        for (let index = 0; index < 40; index++) await directory.getFileHandle(`z${index}.txt`, {create: true});
        await directory.getFileHandle('app.js', {create: true});
        await window.renderWritableExplorer();
        Object.assign(document.getElementById('root').style, {height: '300px', overflow: 'auto'});
    });
    const row = path => page.locator(`[data-path="${path}"]`);
    await row('app.js').click({button: 'right'});
    await page.getByRole('menuitem', {name: '既定のアプリで開く', exact: true}).click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    const places = () => page.evaluate(() => {
        const root = document.getElementById('root');
        const {top, bottom, left} = document.querySelector('[role="alert"]').getBoundingClientRect();
        const seen = document.elementFromPoint(left + 10, (top + bottom) / 2)?.getAttribute('role');
        return {scroll: root.scrollTop, gap: Math.round(root.getBoundingClientRect().bottom - bottom), seen};
    });
    assert.deepEqual(await places(), {scroll: 0, gap: 0, seen: 'alert'});
    // At the end of the list the message stands after the last row instead of over it.
    await page.evaluate(() => document.getElementById('root').scrollTo(0, 1e6));
    const last = await row('z9.txt').boundingBox();
    assert.ok(last.y + last.height <= (await alert.boundingBox()).y + 1);
});

test('copies folders and files dropped from the computer, with every level of the folder', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderWritableExplorer());
    const outside = await mkdtemp(path.join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'twpf-drop-'));
    t.after(() => rm(outside, {recursive: true, force: true}));
    const folder = path.join(outside, '教材');
    for (const name of ['sub/deep', 'empty', '.git']) await mkdir(path.join(folder, name), {recursive: true});
    await writeFile(path.join(folder, 'top.txt'), 'top\n');
    await writeFile(path.join(folder, 'sub/middle.txt'), 'middle\n');
    await writeFile(path.join(folder, 'sub/deep/bottom.bin'), Buffer.from([0, 1, 2, 255]));
    await writeFile(path.join(folder, '.git/HEAD'), 'ref: refs/heads/main\n');
    await writeFile(path.join(outside, 'loose.txt'), 'loose\n');

    const row = item => page.locator(`[data-path="${item}"]`);
    await expect(row('destination')).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    const dropOn = async (item, files) => {
        const box = await row(item).boundingBox();
        assert.ok(box);
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await cdp.send('Input.dispatchDragEvent', {type, x, y, data: {items: [], files, dragOperationsMask: 1}});
        }
    };
    await dropOn('destination', [folder, path.join(outside, 'loose.txt')]);
    await expect(row('destination/教材')).toBeVisible();
    await expect(row('destination/loose.txt')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    assert.deepEqual(await page.evaluate(async () => {
        const list = async (directory, prefix = '') => {
            const found = [];
            for await (const handle of directory.values()) {
                const name = `${prefix}${handle.name}`;
                found.push(handle.kind === 'file' ? `${name}=${[...new Uint8Array(await (await handle.getFile()).arrayBuffer())].join(',')}` : `${name}/`);
                if (handle.kind === 'directory') found.push(...await list(handle, `${name}/`));
            }
            return found.sort();
        };
        const root = await navigator.storage.getDirectory();
        return list(await (await root.getDirectoryHandle('destination')).getDirectoryHandle('教材'));
    }), ['empty/', 'sub/', 'sub/deep/', 'sub/deep/bottom.bin=0,1,2,255', 'sub/middle.txt=109,105,100,100,108,101,10',
        'top.txt=116,111,112,10']);

    // A folder of the same name is already there, so nothing is copied over it.
    await writeFile(path.join(folder, 'top.txt'), 'changed\n');
    await dropOn('destination', [folder]);
    await expect(page.getByRole('alert')).toContainText('コピーできませんでした 教材 — 同じ名前のファイルまたはフォルダがあります。');
    assert.equal(await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const copied = await (await root.getDirectoryHandle('destination')).getDirectoryHandle('教材');
        return (await (await copied.getFileHandle('top.txt')).getFile()).text();
    }), 'top\n');
});

const names = async page => page.locator('[role="treeitem"] .twpf-explorer-name').allTextContents();

test('shows unsaved and Git change markers in the file list', async t => {
    const page = await open(t);
    await page.evaluate(() => window.renderFileStatuses('ja'));
    const file = page.getByRole('treeitem', {name: 'project.source.json、未保存の変更あり、Git のインデックスに追加済み、保存済・未コミットの変更'});
    assert.equal(await file.locator('[data-tw-plus-unsaved-marker]').textContent(), ' *');
    await expect(file.locator('.twpf-explorer-name')).toHaveCSS('font-weight', '700');
    await expect(page.getByRole('treeitem', {name: 'README.md、未追跡'}).locator('.twpf-explorer-marker')).toHaveText('✨');
    await expect(page.getByRole('treeitem', {name: '.gitignore'}).locator('.twpf-explorer-marker')).toHaveCount(0);
    await page.locator('[data-path="docs"]').click();
    const deleted = page.locator('[data-path="docs/old.txt"]');
    await expect(deleted).toHaveAccessibleName(/削除/);
    await expect(deleted).toHaveAttribute('aria-disabled', 'true');
    await expect(deleted.locator('.twpf-explorer-name')).toHaveCSS('text-decoration-line', 'line-through');
    await page.locator('[data-path="old-folder"]').click();
    await expect(page.locator('[data-path="old-folder/old.txt"] .twpf-explorer-name')).toHaveCSS('text-decoration-line', 'line-through');
    await file.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), 'project.source.json');
});

test('lists the folder with folders first and .git hidden, and loads a folder when it is expanded', async t => {
    const page = await open(t);
    assert.equal(await page.evaluate(() => window.renderExplorer('en')), '16.14.0');
    const tree = page.getByRole('tree', {name: 'Project folder'});
    await expect(tree.getByRole('treeitem')).toHaveCount(8);
    assert.deepEqual(await names(page), ['assets', 'docs', 'extensions',
        '.gitignore', 'embedded-extensions.json', 'project.source.json', 'README.md', 'sb3-source.json']);

    const assets = tree.getByRole('treeitem', {name: 'assets, Costume and sound files'});
    await expect(assets).toHaveAttribute('aria-expanded', 'false');
    await expect(assets).toHaveAttribute('aria-level', '1');
    await expect(tree.getByRole('treeitem', {name: 'project.source.json, Saved, not committed, Project data'})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: 'README.md, Untracked'})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: 'README.md, Untracked'})).not.toHaveAttribute('aria-expanded');

    await assets.click();
    await expect(assets).toHaveAttribute('aria-expanded', 'true');
    const svg = tree.getByRole('treeitem', {name: `${a}.svg, Stage · backdrop backdrop1, Cat · costume cat-a`});
    await expect(svg).toHaveAttribute('aria-level', '2');
    await expect(tree.getByRole('treeitem', {name: `${c}.wav, Cat · sound Meow`})).toHaveAttribute('aria-level', '2');
    assert.deepEqual((await names(page)).slice(0, 4), ['assets', `${a}.svg`, `${b}.png`, `${c}.wav`]);
    assert.deepEqual(await page.evaluate(() => window.opened), [], 'a folder is not opened as a file');

    await svg.click();
    assert.deepEqual(await page.evaluate(() => window.opened), [{path: `assets/${a}.svg`, name: `${a}.svg`, kind: 'file'}]);
    await assets.click();
    await expect(assets).toHaveAttribute('aria-expanded', 'false');
    await expect(svg).toHaveCount(0);
});

test('the tree comes back as it was left, and as a screen state sets it', async t => {
    const page = await open(t);
    await page.evaluate(() => window.renderExplorer('en'));
    const tree = page.getByRole('tree', {name: 'Project folder'});
    const assets = tree.getByRole('treeitem', {name: 'assets, Costume and sound files'});
    await assets.click();
    const svg = tree.getByRole('treeitem', {name: `${a}.svg, Stage · backdrop backdrop1, Cat · costume cat-a`});
    await svg.click();
    await expect(svg).toHaveAttribute('aria-selected', 'true');
    assert.deepEqual(await page.evaluate(() => window.explorerState()), {expanded: ['assets'], selected: `assets/${a}.svg`});

    // The side panel shows another view, and then the explorer again.
    await page.evaluate(() => window.unmountExplorer());
    await page.evaluate(() => window.renderExplorer('en'));
    await expect(assets).toHaveAttribute('aria-expanded', 'true');
    await expect(svg).toHaveAttribute('aria-selected', 'true');

    // A project opened again with this folder applies the tree its screen state saved.
    await page.evaluate(() => window.applyExplorerState({expanded: ['docs'], selected: 'docs/notes.txt'}));
    const docs = tree.getByRole('treeitem', {name: 'docs'});
    await expect(docs).toHaveAttribute('aria-expanded', 'true');
    await expect(assets).toHaveAttribute('aria-expanded', 'false');
    await expect(tree.getByRole('treeitem', {name: 'notes.txt'})).toHaveAttribute('aria-selected', 'true');
});

test('places folder and file descriptions below their names in a narrow tree', async t => {
    const page = await open(t);
    await page.evaluate(async () => {
        document.getElementById('root').style.width = '235px';
        await window.renderExplorer('en');
    });
    const tree = page.getByRole('tree');
    const assets = tree.getByRole('treeitem', {name: 'assets, Costume and sound files'});
    await assets.click();
    const asset = tree.getByRole('treeitem', {name: `${a}.svg, Stage · backdrop backdrop1, Cat · costume cat-a`});
    const source = tree.getByRole('treeitem', {name: 'project.source.json, Saved, not committed, Project data'});
    for (const item of [assets, asset, source]) {
        const description = item.locator('.twpf-explorer-description');
        await expect(description).toBeVisible();
        await expect(description).toHaveCSS('background-color', 'rgba(128, 128, 128, 0.12)');
        const layout = await item.evaluate(row => {
            const label = row.querySelector('.twpf-explorer-label');
            const description = row.querySelector('.twpf-explorer-description');
            const labelBox = label.getBoundingClientRect();
            const descriptionBox = description.getBoundingClientRect();
            return {
                below: descriptionBox.top >= labelBox.bottom,
                aligned: descriptionBox.left === labelBox.left,
                fontScale: parseFloat(getComputedStyle(description).fontSize) / parseFloat(getComputedStyle(label).fontSize),
                fits: description.scrollWidth === description.clientWidth
            };
        });
        assert.deepEqual(layout, {below: true, aligned: true, fontScale: 0.75, fits: true});
    }
    const description = asset.locator('.twpf-explorer-description');
    assert.ok(await description.evaluate(element =>
        element.getBoundingClientRect().height > 2 * parseFloat(getComputedStyle(element).lineHeight)));
    await expect(asset).toHaveAttribute('title', `${a}.svg, Stage · backdrop backdrop1, Cat · costume cat-a`);
    await expect(tree.locator('[data-path="README.md"] .twpf-explorer-description')).toHaveCount(0);
});

test('moves, expands and opens with the keyboard', async t => {
    const page = await open(t);
    await page.evaluate(() => window.renderExplorer('en'));
    const tree = page.getByRole('tree');
    const item = name => tree.getByRole('treeitem', {name: new RegExp(`^${name.replace(/[.]/gu, '\\.')}(,|$)`, 'u')});
    await expect(item('assets')).toHaveAttribute('tabindex', '0');
    await item('assets').focus();

    await page.keyboard.press('ArrowDown');
    await expect(item('docs')).toBeFocused();
    await page.keyboard.press('End');
    await expect(item('sb3-source.json')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(item('assets')).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(item('assets')).toHaveAttribute('aria-expanded', 'true');
    await expect(item(`${a}.svg`)).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(item(`${a}.svg`)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(`${b}.png`)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(`${c}.wav`)).toBeFocused();
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.opened), [{path: `assets/${c}.wav`, name: `${c}.wav`, kind: 'file'}]);

    await page.keyboard.press('ArrowLeft');
    await expect(item('assets')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(item('assets')).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowDown');
    await expect(item('docs')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(item('docs')).toHaveAttribute('aria-expanded', 'true');
    await expect(item('notes.txt')).toHaveAttribute('aria-level', '2');
    assert.equal(await page.evaluate(() => window.opened.length), 1, 'Enter on a folder expands it without opening');
});

test('shows Japanese labels and descriptions', async t => {
    const page = await open(t);
    await page.evaluate(() => window.renderExplorer('ja'));
    const tree = page.getByRole('tree', {name: '作品フォルダ'});
    await expect(tree.getByRole('treeitem', {name: 'project.source.json、保存済・未コミットの変更、作品データ'})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: 'sb3-source.json、作品フォルダの目録'})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: 'embedded-extensions.json、埋め込み拡張の一覧'})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: 'README.md、未追跡'})).toBeVisible();
    await tree.getByRole('treeitem', {name: 'assets、コスチュームと音のファイル'}).click();
    await expect(tree.getByRole('treeitem', {name: `${a}.svg、ステージの背景 backdrop1、Cat のコスチューム cat-a`})).toBeVisible();
    await expect(tree.getByRole('treeitem', {name: `${c}.wav、Cat の音 Meow`})).toBeVisible();
    await expect(page.locator('.twpf-explorer-icon img:not([hidden])')).toHaveCount(2);
    const screenshot = process.env.TWPF_EXPLORER_SCREENSHOT;
    if (screenshot) await page.locator('#root').screenshot({path: screenshot});
});

test('shows an icon for each kind of entry and thumbnails for images', async t => {
    const page = await open(t);
    await page.evaluate(() => window.renderExplorer('en'));
    const tree = page.getByRole('tree');
    const row = file => tree.locator(`[data-path="${file}"]`);
    const icon = file => row(file).locator('.twpf-explorer-icon');
    const expectIcons = async kinds => {
        for (const [file, kind] of Object.entries(kinds)) await expect(icon(file), file).toHaveAttribute('data-icon', kind);
    };
    await expectIcons({'assets': 'folder', 'docs': 'folder', 'extensions': 'folder', '.gitignore': 'file',
        'embedded-extensions.json': 'json', 'project.source.json': 'project', 'sb3-source.json': 'project',
        'README.md': 'text'});

    const svgName = `${a}.svg, Stage · backdrop backdrop1, Cat · costume cat-a`;
    await row('assets').click();
    await row('docs').click();
    await row('extensions').click();
    await expectIcons({'assets': 'folder-open', [`assets/${a}.svg`]: 'image', [`assets/${b}.png`]: 'image',
        [`assets/${c}.wav`]: 'sound', 'docs/notes.txt': 'text', 'docs/scan.png': 'image', 'extensions/hello.js': 'code'});

    for (const file of [`assets/${a}.svg`, `assets/${b}.png`]) {
        await expect(icon(file)).toHaveAttribute('data-thumbnail', 'loaded');
        await expect(icon(file).locator('img')).toHaveAttribute('src', /^blob:/u);
        await expect(icon(file).locator('img')).toHaveAttribute('alt', '');
        await expect(icon(file).locator('svg')).toHaveCount(0);
    }
    await expect(row(`assets/${a}.svg`)).toHaveAttribute('aria-label', svgName);
    await expect(tree.getByRole('treeitem', {name: svgName})).toBeVisible();
    await expect(icon('docs/scan.png')).toHaveAttribute('data-thumbnail', 'skipped');
    await expect(icon('docs/scan.png').locator('img')).toHaveCount(0);
    await expect(icon('docs/scan.png').locator('svg')).toHaveCount(1);
    await expect(icon(`assets/${c}.wav`)).not.toHaveAttribute('data-thumbnail');

    // Collapsing a folder removes its rows, and their object URLs go with them.
    const urls = await page.evaluate(() => window.objectUrls);
    assert.equal(urls.created.length, 2);
    await row('assets').click();
    assert.deepEqual((await page.evaluate(() => window.objectUrls.revoked)).sort(), [...urls.created].sort());
    await row('assets').click();
    await expect(icon(`assets/${b}.png`)).toHaveAttribute('data-thumbnail', 'loaded');
    await page.evaluate(() => window.unmountExplorer());
    const after = await page.evaluate(() => window.objectUrls);
    assert.equal(after.created.length, 4);
    assert.deepEqual([...after.revoked].sort(), [...after.created].sort());
});

test('loads a thumbnail only when its row is shown', async t => {
    const page = await open(t);
    // The tree starts below the fold, and the folder is expanded without scrolling to it.
    await page.addStyleTag({content: '#root{margin-top:150vh}'});
    await page.evaluate(() => window.renderExplorer('en'));
    await page.locator('[data-path="assets"]').evaluate(button => button.click());
    const png = page.locator(`[data-path="assets/${b}.png"] .twpf-explorer-icon`);
    await expect(png).toHaveAttribute('data-thumbnail', 'waiting');
    await png.scrollIntoViewIfNeeded();
    await expect(png).toHaveAttribute('data-thumbnail', 'loaded');
});

test('shows a message in the tree when the folder cannot be read', async t => {
    const page = await open(t, {withFolder: false});
    await page.evaluate(() => window.renderDenied('ja'));
    await expect(page.getByRole('tree', {name: '作品フォルダ'}).getByRole('treeitem', {name: 'このフォルダを読む許可がありません。'}))
        .toBeVisible();
    await page.evaluate(() => window.renderDenied('en'));
    await expect(page.getByRole('treeitem', {name: 'Permission to read this folder was not granted.'})).toBeVisible();
});
