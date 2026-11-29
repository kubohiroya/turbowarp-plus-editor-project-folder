import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium, expect} from '@playwright/test';
import {serveEditorRuntime} from '@kubohiroya/turbowarp-plus-editor-test-runtime';

async function fixture(t) {
    const server = await serveEditorRuntime({script: fileURLToPath(new URL('./browser-project-details-page.js', import.meta.url))});
    const browser = await chromium.launch({headless: true});
    t.after(async () => {await browser.close(); await server.close();});
    const page = await browser.newPage({timezoneId: 'Asia/Tokyo'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.goto(server.url);
    await page.waitForFunction(() => typeof openDetails === 'function');
    return page;
}

test('stored folders retain their save name and show repository identity and locally known upstream counts', async t => {
    const page = await fixture(t);
    const ids = await page.evaluate(() => openDetails());
    const dialog = page.locator('dialog[data-browser-projects="open"]');
    const row = dialog.locator(`[data-browser-project="${ids.repository}"]`);
    await expect(row.locator('summary')).toHaveText('📁Saved project');
    await expect(row.locator('details')).not.toHaveAttribute('open', '');
    await expect(row.getByRole('button', {name: '開く', exact: true})).toBeHidden();
    await row.locator('summary').focus();
    await page.keyboard.press('Enter');
    await expect(row.locator('details')).toHaveAttribute('open', '');
    await page.keyboard.press('Space');
    await expect(row.locator('details')).not.toHaveAttribute('open', '');
    await row.locator('summary').click();
    await expect(row.locator('time')).toContainText('更新:');
    await expect(row).toContainText('リポジトリ: turbowarp-tmp-20261129');
    await expect(row.getByRole('link')).toHaveAttribute('href', 'https://github.com/kubohiroya/turbowarp-tmp-20261129');
    await expect(row).toContainText('main · origin/main: ahead 2 / behind 1');
    await expect(row).toContainText('最後に取得した GitHub の履歴に含まれないローカルコミットがあります。');
    let confirmation;
    page.once('dialog', async prompt => {confirmation = prompt.message(); await prompt.dismiss();});
    await row.getByRole('button', {name: '削除…', exact: true}).click();
    assert.match(confirmation, /ローカルコミットがあります/u);
    assert.match(confirmation, /編集中の変更を保存してから ZIP で書き出し/u);
    await expect(row).toBeVisible();
    await expect(row.locator('[data-browser-project-checked]')).toHaveText('最終確認：2026/11/29 17:00');
    await expect(dialog.locator(`[data-browser-project="${ids.plain}"] [data-browser-project-repository]`)).toHaveCount(0);
    const broken = dialog.locator(`[data-browser-project="${ids.broken}"]`);
    await expect(broken).toContainText('Git の情報を読み込めませんでした。');
    await broken.locator('summary').click();
    await expect(broken.getByRole('button', {name: '開く', exact: true})).toBeEnabled();
    await row.getByRole('button', {name: '開く', exact: true}).click();
    await expect(dialog).toHaveCount(0);
    assert.equal(await page.evaluate(() => choice), 'Saved project');
});

test('a pending repository read never blocks cancellation or adds stale rows after the picker closes', async t => {
    const page = await fixture(t);
    const ids = await page.evaluate(() => openDetails({pending: true}));
    const dialog = page.locator('dialog[data-browser-projects="open"]');
    const row = dialog.locator(`[data-browser-project="${ids.repository}"]`);
    await row.locator('summary').click();
    await expect(row).toContainText('Git の情報を確認中…');
    await expect(row.getByRole('button', {name: '開く', exact: true})).toBeEnabled();
    await page.waitForFunction(() => typeof finishDetails === 'function');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.evaluate(() => finishDetails());
    await expect(page.locator('[data-browser-project-repository]')).toHaveCount(0);
    assert.equal(await page.evaluate(() => choice), null);
});

test('an unknown remote check time is not replaced with the folder update or the current time', async t => {
    const page = await fixture(t);
    const ids = await page.evaluate(() => openDetails({checkedAt: null}));
    const row = page.locator(`[data-browser-project="${ids.repository}"]`);
    await row.locator('summary').click();
    await expect(row.locator('[data-browser-project-checked]')).toHaveText('最終確認：未確認');
    await expect(row.locator('time')).toContainText('更新:');
});

test('a failed OPFS create explains the quota, removes only the incomplete folder and allows retry', async t => {
    const page = await fixture(t);
    await page.evaluate(() => openDetails());
    const dialog = page.locator('dialog[data-browser-projects="open"]');
    await expect(dialog.locator('li')).toHaveCount(3);
    await dialog.getByRole('button', {name: '閉じる', exact: true}).click();
    const before = await page.evaluate(() => storageEntries());
    await page.evaluate(() => openCreateWithQuotaFailure());
    const create = page.locator('dialog[data-browser-projects="create"]');
    await create.getByRole('button', {name: '作成', exact: true}).click();
    await expect(create.getByRole('alert')).toContainText('ブラウザーの保存容量が足りません。');
    assert.deepEqual(await page.evaluate(() => storageEntries()), before);
    await expect(create.getByLabel('名前')).toHaveValue('Quota fixture');
    await create.getByRole('button', {name: '作成', exact: true}).click();
    await expect(create).toHaveCount(0);
    const after = await page.evaluate(() => storageEntries());
    assert.equal(after.projects.length, before.projects.length + 1);
    assert.equal(after['project-info'].length, before['project-info'].length + 1);
});
