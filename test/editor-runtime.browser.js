import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium, expect} from '@playwright/test';
import {serveEditorRuntime} from '@kubohiroya/turbowarp-plus-editor-test-runtime';

const block = (opcode, {next = null, parent = null, inputs = {}, fields = {}, x = 0, y = 0} = {}) =>
    ({opcode, next, parent, inputs, fields, shadow: false, topLevel: parent === null, ...(parent === null ? {x, y} : {})});
const target = (isStage, name, blocks) => ({isStage, name, variables: isStage ? {'var-1': ['score', 0]} : {}, lists: {}, broadcasts: {},
    blocks, comments: {}, currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: isStage ? 0 : 1,
    ...(isStage ? {} : {visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'})});
const project = cat => ({targets: [target(true, 'Stage', {}), target(false, 'Cat', cat)], monitors: [], extensions: [], meta: {semver: '3.0.0'}});
const cat = () => ({
    flag: block('event_whenflagclicked', {next: 'move'}),
    move: block('motion_movesteps', {parent: 'flag', inputs: {STEPS: [1, [4, '10']]}})
});
const withTurn = () => {
    const blocks = cat();
    blocks.move.next = 'turn';
    blocks.turn = block('motion_turnright', {parent: 'move', inputs: {DEGREES: [1, [4, '15']]}});
    return blocks;
};

async function open(t, {device = false} = {}) {
    const server = await serveEditorRuntime({script: fileURLToPath(new URL('./editor-runtime-page.js', import.meta.url))});
    const browser = await chromium.launch({headless: true});
    t.after(async () => {await browser.close(); await server.close();});
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.url);
    if (!device) assert.equal(await page.evaluate(value => openFolder(value), project(cat())), 'opened');
    t.after(() => assert.deepEqual(errors, []));
    const change = async blocks => {
        await page.evaluate(async value => {await folder.write('project.source.json', value); dispatchEvent(new Event('focus'));}, project(blocks));
    };
    return {page, change};
}

for (const deliverNotifications of [true, false]) {
    test(`an atomic replacement of a device project file applies through ${deliverNotifications ? 'the native directory observer' : 'periodic scans when notifications are lost'}`, async t => {
        const root = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'twpf-device-watch-'));
        t.after(() => rm(root, {recursive: true, force: true}));
        const projectFile = join(root, 'project.source.json');
        await mkdir(join(root, 'assets'));
        await writeFile(projectFile, JSON.stringify(project(cat())));
        await writeFile(join(root, 'embedded-extensions.json'), JSON.stringify({formatVersion: 1, extensions: []}));
        await writeFile(join(root, 'sb3-source.json'), JSON.stringify({formatVersion: 1, project: 'project.source.json',
            embeddedExtensions: 'embedded-extensions.json', assetsDirectory: 'assets', archiveEntries: ['project.json']}));

        const {page} = await open(t, {device: true});
        // Chromium supplies a real directory handle for a drop dispatched through CDP, with no system input.
        await page.evaluate(deliver => {
            for (const type of ['dragenter', 'dragover']) addEventListener(type, event => event.preventDefault());
            addEventListener('drop', event => {
                event.preventDefault();
                globalThis.deviceFolderOpened = event.dataTransfer.items[0].getAsFileSystemHandle()
                    .then(directory => openDeviceFolder(directory, deliver));
            }, {once: true});
        }, deliverNotifications);
        const cdp = await page.context().newCDPSession(page);
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await cdp.send('Input.dispatchDragEvent', {type, x: 10, y: 10, data: {items: [], files: [root], dragOperationsMask: 1}});
        }
        assert.equal(await page.evaluate(() => deviceFolderOpened), 'opened');
        await page.waitForFunction(() => deviceObservation.attached, null, {timeout: 10_000});
        const loads = await page.evaluate(() => folder.loads());

        const replacement = join(root, 'project.source.new');
        const changed = JSON.stringify(project(withTurn()));
        await writeFile(replacement, changed);
        await utimes(replacement, 1234567890, 1234567890);
        await rename(replacement, projectFile);

        await page.waitForFunction(() => deviceObservation.sawProject && folder.workspaceBlocks().includes('motion_turnright'), null, {timeout: 15_000});
        assert.equal(await page.evaluate(() => folder.loads()), loads);
        assert.equal(await page.evaluate(() => folder.applications()), 1);
        assert.equal(await readFile(projectFile, 'utf8'), changed);
    });
}

test('an added block from the folder reaches the VM and the workspace without reloading the project', async t => {
    const {page, change} = await open(t);
    assert.deepEqual(await page.evaluate(() => folder.workspaceBlocks()), ['event_whenflagclicked', 'math_number', 'motion_movesteps']);
    const loads = await page.evaluate(() => folder.loads());
    await change(withTurn());
    await page.waitForFunction(() => folder.workspaceBlocks().includes('motion_turnright'), null, {timeout: 15_000});
    assert.deepEqual(await page.evaluate(() => folder.vmBlocks()),
        ['event_whenflagclicked', 'math_number', 'math_number', 'motion_movesteps', 'motion_turnright']);
    assert.equal(await page.evaluate(() => folder.loads()), loads, 'the project was not reloaded');
    assert.equal(await page.evaluate(() => folder.runtime.isProjectDirty()), false);
});

test('an edit in the workspace holds the folder change until the user chooses', async t => {
    const {page, change} = await open(t);
    await page.evaluate(() => {
        const created = folder.runtime.workspace.newBlock('motion_turnleft');
        created.initSvg();
        created.render();
    });
    await page.waitForFunction(() => folder.runtime.isProjectDirty());
    await change(withTurn());
    await page.waitForFunction(() => folder.notice() && !folder.notice().hidden, null, {timeout: 15_000});
    assert.equal(await page.evaluate(() => folder.vmBlocks().includes('motion_turnright')), false, 'the VM keeps the edit');
    assert.equal(await page.evaluate(() => folder.workspaceBlocks().includes('motion_turnleft')), true);
});

test('a folder that is not a project folder shows the error dialog and leaves the project as it is', async t => {
    const {page} = await open(t);
    const loads = await page.evaluate(() => folder.loads());
    const blocks = await page.evaluate(() => folder.vmBlocks());
    assert.equal(await page.evaluate(() => folder.openNotProject()), 'not-project');
    const dialog = page.getByRole('alertdialog', {name: 'Cannot Open Folder'});
    await expect(dialog).toContainText('This folder is not a project folder.');
    await dialog.getByRole('button', {name: 'OK'}).click();
    await expect(dialog).toHaveCount(0);
    assert.equal(await page.evaluate(() => folder.loads()), loads, 'the project was not reloaded');
    assert.deepEqual(await page.evaluate(() => folder.vmBlocks()), blocks);
    assert.equal(await page.evaluate(() => folder.directoryName()), 'Folder');
});
