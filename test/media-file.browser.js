import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium, expect} from '@playwright/test';
import {build} from 'vite';

const origin = 'http://localhost:41021';
const redSquare = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="50" height="50" fill="#ff0000"/></svg>';

async function open(t) {
    const [{output}] = await build({configFile: false, logLevel: 'silent', root: fileURLToPath(new URL('..', import.meta.url)),
        define: {'process.env.NODE_ENV': '"development"'},
        build: {write: false, minify: false, target: 'es2017',
            rolldownOptions: {treeshake: {moduleSideEffects: id => !id.includes('/@kubohiroya/turbowarp-plus-editor-windows/')}},
            lib: {entry: fileURLToPath(new URL('./media-file-page.js', import.meta.url)), formats: ['es'], fileName: () => 'harness.js'}}});
    const scripts = new Map(output.map(chunk => [`/${chunk.fileName}`, chunk.code]));
    const browser = await chromium.launch({headless: true});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport: {width: 900, height: 600}});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {if (message.type() === 'error') errors.push(message.text());});
    t.after(() => assert.deepEqual(errors, []));
    await page.route(`${origin}/**`, route => {
        const {pathname} = new URL(route.request().url());
        return scripts.has(pathname) ? route.fulfill({body: scripts.get(pathname), contentType: 'text/javascript'}) :
            route.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%}
                #root{height:100%;color:#333}</style><div id="root"></div><script type="module" src="/harness.js"></script>`});
    });
    await page.goto(origin);
    await page.waitForFunction(() => typeof openPreview === 'function');
    return page;
}
const status = page => page.getByRole('status');
const button = (page, name) => page.getByRole('button', {name, exact: true});
const deleteShape = async page => {
    const frame = page.frameLocator('iframe');
    await frame.locator('#svgcontent rect').first().click({position: {x: 20, y: 20}});
    await frame.getByRole('button', {name: '削除', exact: true}).click();
};
const text = (page, path) => page.evaluate(async path => (await readFile(path)).text(), path);

test('a picture opens as a preview, and is edited and saved from its tab', async t => {
    const page = await open(t);
    await page.evaluate(async source => {await writeFile('docs/logo.svg', source); await openPreview('docs/logo.svg');}, redSquare);
    await expect(page.locator('img')).toBeVisible();
    await expect(page.locator('iframe')).toHaveCount(0);
    assert.equal(await page.evaluate(() => preview.fileEdit), undefined);
    await button(page, '編集').click();
    await expect(button(page, 'ファイルを保存')).toBeDisabled();
    await deleteShape(page);
    await expect(button(page, 'ファイルを保存')).toBeEnabled();
    assert.deepEqual(await page.evaluate(() => [preview.fileEdit.path, preview.fileEdit.isDirty(),
        new TextDecoder().decode(preview.fileEdit.readUnsaved()).includes('rect')]), ['docs/logo.svg', true, false]);
    if (process.env.TWPF_SCREENSHOT) await page.screenshot({path: process.env.TWPF_SCREENSHOT});

    // Closing asks before unsaved edits are lost.
    await page.evaluate(() => preview.requestClose());
    const dialog = page.getByRole('dialog', {name: '未保存の編集'});
    await dialog.getByRole('button', {name: 'キャンセル', exact: true}).click();
    assert.equal(await page.evaluate(() => closedTabs), 0);

    await page.evaluate(() => preview.fileEdit.save());
    await expect(status(page)).toHaveText('「logo.svg」に保存しました');
    assert.ok(!(await text(page, 'docs/logo.svg')).includes('rect'));
    assert.deepEqual(await page.evaluate(() => listFiles('docs')), ['logo.svg']);
    await page.evaluate(() => preview.requestClose());
    assert.equal(await page.evaluate(() => closedTabs), 1);
});

test('a file changed outside the tab is not overwritten', async t => {
    const page = await open(t);
    await page.evaluate(async source => {await writeFile('logo.svg', source); await openPreview('logo.svg');}, redSquare);
    await button(page, '編集').click();
    await deleteShape(page);
    await expect(button(page, 'ファイルを保存')).toBeEnabled();
    await page.evaluate(() => writeFile('logo.svg', '<svg/>'));
    assert.equal(await page.evaluate(async () => (await preview.fileEdit.saveWithResult()).status), 'failed');
    await expect(status(page)).toHaveText(/このタブの外で変更されました/u);
    assert.equal(await text(page, 'logo.svg'), '<svg/>');
    assert.equal(await page.evaluate(() => preview.fileEdit.isDirty()), true);
});

test('a project asset is saved beside the assets folder, and again into the same copy', async t => {
    const page = await open(t);
    const name = `${'a'.repeat(32)}.svg`;
    const source = redSquare.replace('<rect', '<rect x="50" y="50" width="50" height="50" fill="#0000ff"/><rect');
    await page.evaluate(async ([name, source]) => {await writeFile(`assets/${name}`, source); await openPreview(`assets/${name}`);}, [name, source]);
    await button(page, '編集').click();
    for (const rects of [1, 0]) {
        await deleteShape(page);
        await expect(button(page, '別名で保存')).toBeEnabled();
        assert.equal(await page.evaluate(() => preview.fileEdit.readUnsaved()), undefined);
        assert.deepEqual(await page.evaluate(() => preview.fileEdit.saveWithResult()), {status: 'saved', copy: true});
        await expect(status(page)).toHaveText(`「${name}」に保存しました`);
        assert.equal((await text(page, name)).split('<rect').length - 1, rects);
    }
    // Any other file in the assets folder would keep the project from opening.
    assert.deepEqual(await page.evaluate(() => Promise.all([listFiles('assets'), listFiles()])), [[name], [name]]);
    assert.equal(await text(page, `assets/${name}`), source);
});

test('a copy appears in the folder it was saved to', async t => {
    const page = await open(t);
    const name = `${'a'.repeat(32)}.svg`;
    await page.evaluate(async ([name, source]) => {await writeFile(`assets/${name}`, source); await openFolder();}, [name, redSquare]);
    const row = name => page.getByRole('treeitem').filter({hasText: name});
    await row('assets').click();
    await row(name).click();
    await button(page, '編集').click();
    await deleteShape(page);
    await expect(row(name)).toHaveCount(1);
    await button(page, '別名で保存').click();
    await expect(row(name)).toHaveCount(2);
    await expect(row('assets')).toHaveAttribute('aria-expanded', 'true');
});

test('only files with an editor offer editing', async t => {
    const page = await open(t);
    await page.evaluate(async () => {await writeFile('icon.ico', 'x'); await openPreview('icon.ico');});
    await expect(status(page)).toHaveText('このメディアを開けません。');
    await expect(button(page, '編集')).toHaveCount(0);
});
