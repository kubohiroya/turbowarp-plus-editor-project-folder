# TurboWarp Plus Editor Project Folder

[日本語](README.ja.md)

This package opens and saves sb3-toolchain project folders (source formats 1 and 2) in TurboWarp Plus Editor. It loads the project JSON and local image and audio assets directly from a directory handle. Saving updates `project.source.json` in the selected folder and checks the source for external changes before writing.

## Integration

- `mountProjectFolder({vm, document, host})` attaches the folder session to a workspace. Call `dispose()` when the workspace is replaced.
- `renderProjectFolderMenu(createElement, props)` supplies the existing open and save commands to the host's file menu.
- One folder holds one project, at its root. A folder is a project folder when its root has `project.source.json`, `sb3-source.json` and `embedded-extensions.json`. When the folder the user opens (with **Open Folder…**, **Open Folder Saved in This Browser…** or a host's `openDirectory`) is not a project folder, an error dialog says “This folder is not a project folder.” in the locale of the command, and nothing opens: the open project stays, unsaved edits are not asked about, and `followProjectFolder` listeners are not called. The dialog is a modal `<dialog>` (`role="alertdialog"`, `data-project-folder-error="not-project"`) with a title and an **OK** button that closes it and returns the focus. A project folder whose files are broken or of an unsupported format reports its error in the status line as before. Saving a new project folder with `createFromSnapshot` is not affected.
- The mounted session's `openDirectory(handle, confirmReplace, root?, options?)` accepts a directory handle already selected by the host. It uses the same project validation and unsaved-edit confirmation as the file menu, and resolves with `'opened'`, `'cancelled'` or `'not-project'` (`OpenResult`). With `'not-project'` nothing changed, and the error dialog is shown unless `options.notProjectDialog` is `false`, for a host that tells the user in its own way; `options.locale` sets the dialog's locale, which defaults to the `locale` of `mountProjectFolder`. Save still targets the opened project folder. `root` names the folder the user chose, for a host that located the project in it; it defaults to `handle` (pass `undefined` to give only `options`). `showNotProjectFolderDialog({document, locale})` shows the dialog, and `notProjectFolderMessage(locale)` gives its message, for hosts that opted out.
- The mounted session's `directory` is the folder the loaded project came from. It becomes `null` once another project loads or the folder is detached, so a host can tell projects apart by it.
- The mounted session's `root` is the folder the user chose for that project: `directory` itself, unless a host gave another folder to `openDirectory`. It is `null` whenever `directory` is. The browser cannot read a folder's parent, so a host binds a Git repository to `root`.
- `host.screenState` keeps the Editor's screen state in the folder, as the workbench's `installProjectScreenState` provides it. A project folder is not an SB3, so the state goes into `.tw-plus/workspace.json`. Opening the folder reads it and passes it with `prepareLoad(text)` before the project loads. Saving writes `serialize()`, even when the project itself is unchanged, and skips the write when only the save time differs. A failure to read or write it never fails the open or the save. The session also registers the `projectFolder` slice: the expanded folders and the selected entry of the explorer. When a folder is created from an SB3, a `.tw-plus/workspace.json` in the snapshot sb3-toolchain (0.26.0 or later) unpacked is written into the folder as it is, so the new folder opens with the same screen. A snapshot without one removes the old `workspace.json` of the folder it overwrites, and keeps the other files in `.tw-plus`.

The host supplies the VM, menu components, and project state callbacks. The built-in open command needs the File System Access folder picker or [project folders in the browser](#project-folders-in-the-browser). Save writes block, variable, list, sprite property, monitor and built-in extension edits to the project file, including state that changes while the project runs. Sprites can be added, removed and renamed, and costumes and sounds added or removed: new asset files are written first, then `sb3-source.json` and the project file, and asset files nothing refers to are deleted last. See [Editor issue #305](https://github.com/kubohiroya/turbowarp-plus-editor/issues/305) and [issue #308](https://github.com/kubohiroya/turbowarp-plus-editor/issues/308).

The project file keeps system and web font references. Embedded font files are saved in `assets/`. See [Editor issue #495](https://github.com/kubohiroya/turbowarp-plus-editor/issues/495).

## Project folders in the browser

Safari and Firefox have no folder picker (`showDirectoryPicker`). In these browsers, project folders live in the browser's own storage, the origin private file system (OPFS). They are read and saved the same way as folders on the device. See [Editor issue #660](https://github.com/kubohiroya/turbowarp-plus-editor/issues/660).

- `browserStorage` of `mountProjectFolder` chooses how they are used.
  - `fallback` (default): only in browsers without the folder picker (Safari, Firefox). The File menu shows **Open Folder…** as unavailable, with a note that this browser cannot open folders on the device, and offers **Open Folder Saved in This Browser…**, which lists the folders in the browser. `projectFolderActions(vm)` reports this as `deviceFolders: false`, so a host's own menu can do the same; its `open` still falls back to the browser's folders for hosts that call it. `createFromSnapshot` asks for the name of a new folder (`title` gives the initial name).
  - `always`: also in browsers with the folder picker. The File menu gets **Open Folder Saved in This Browser…** next to **Open Folder…**, and `projectFolderActions(vm).openBrowser` opens it too.
  - `off`: never.
- Before a folder is open, the explorer explains each available destination and offers its creation button. With `always`, browsers supporting both the picker and OPFS show both choices; Safari and Firefox explain browser storage. The text describes the next step, access from other apps, and how to keep an exported copy.
- The explorer calls its host's `createFolder(location)` with `device` or `browser`. Forward this to `createFromSnapshot({location, ...})`. Omitting `location` preserves the existing picker-first behavior. An explicitly unavailable destination fails instead of silently switching storage.
- The dialog opens, exports as a ZIP, and deletes the folders. It shows how much storage is used and whether the browser keeps it (`persisted`). Its only close control is the frame's ×, named in the display language.
- A folder lives at `turbowarp-plus/projects/<id>/`, and its name and times at `turbowarp-plus/project-info/<id>.json`, outside the folder, so Git never tracks them. Opening a folder reads the project at the root of that stored folder. `create(title, {projectPath})` and `directory(id)` still accept and resolve `projectPath` for compatibility, but the Editor does not open the folder below it.
- Saves to the same folder are serialized per folder with `navigator.locks`. WebKit does not refuse a second `createWritable({mode: 'exclusive'})`, so the lock is what keeps tabs apart. A save updates the folder's time in the list.
- `openBrowserProjects(window)` lists, creates and deletes the folders and reports the storage. `chooseBrowserProject` shows the dialog, and `exportBrowserProject` and `zipDirectory` write the ZIP, for hosts that use them directly. The ZIP is stored without compression and names entries in UTF-8.

The browser may delete these folders when site data is cleared or the site is not used for a while (seven days in Safari). Creating the first folder asks for `navigator.storage.persist()`, which is not a guarantee. The dialog tells the user to export a ZIP or push to GitHub with Git to keep a copy.

The storage-destination choice ships by publishing this package first, pinning the Editor's dependency to that version, and only then landing the host wiring. To roll back, revert the Editor's wiring and the dependency pin together. Projects already created in OPFS are not deleted, and the paths to open them from the in-browser list and export them as a ZIP stay available.

## Dialogs

Every dialog and question of this package opens in the shared frame of `@kubohiroya/turbowarp-plus-editor-windows` (`createPlusDialog`, `PlusDialogFrame` and `confirmDialog`, version 0.3.0, bundled). The host loads `@kubohiroya/turbowarp-plus-editor-windows/styles.css` as a global stylesheet; the package adds no frame styles of its own.

- The × in the header bar is the only close control. It shows no text and is named “Close”. Esc does what the × does, and a click on the backdrop does nothing.
- The action row is at the foot, aligned to the end: Cancel first, the main action last (`data-dialog-action` `cancel`, `confirm` or `delete`).
- The package never calls `window.confirm`, `alert` or `prompt`. Its questions (replacing a project with unsaved edits, discarding edits to reload, overwriting a folder that is not empty, deleting a folder kept in the browser, leaving out unreferenced files, discarding edits to a text file, replacing a text file with the VSCode copy) open in `confirmDialog`. A host that asks in its own way passes `host.confirm(question)` to `mountProjectFolder` (and `confirm` to `createFolderSnapshotWorkflows`); `question` has `title`, `message`, `confirmLabel`, `destructive` and, for the paths left out, `details`, and it resolves `true` to go ahead. `confirmReplace` of `openDirectory` and `openBrowserProject` may return a promise.
- `askInDialog(document, locale, question)` asks a question in the frame, for a host that asks the questions of `host-messages` itself; `omittedFilesPrompt(locale, paths)` gives that question with the paths as `details`.
- While a text file is open in VSCode, its tab shows the frame without a × and without a backdrop. It locks only that tab, so the rest of the Editor stays usable, and it ignores Esc, since leaving has to say whether to import the edits: **Finish without importing** or **Finish and import edits**.

## Creating, copying and renaming folders

A host that makes new projects, saves copies or renames projects uses these members of the mounted session instead of its own helpers. See [Editor issue #679](https://github.com/kubohiroya/turbowarp-plus-editor/issues/679).

```ts
type ProjectFolderDestination = 'browser' | FileSystemDirectoryHandle;
createFromSnapshot({prepareFiles, collectEdits?, current?, title?, destination?, directory?, location?}): Promise<OpenResult>;
copyToFolder({destination, prepareFiles, collectEdits?, current?, title?}): Promise<FileSystemDirectoryHandle | null>;
pickEmptyFolder({locale?, id?}?): Promise<FileSystemDirectoryHandle | null>;
renameCurrentBrowserFolder(title: string): Promise<boolean>;
readonly location: 'browser' | 'device' | null;
readonly locations: readonly ('device' | 'browser')[];
```

- `createFromSnapshot({destination})` writes the new project folder to the destination and opens it, as without `destination`. `'browser'` makes a new folder in the browser's storage with `browserProjects.create(title, {projectPath: ''})` (`title` defaults to `Project`) and removes it again unless the project opens from it: when the user declines, `current()` turns false, or preparing or writing fails. A directory handle is a folder the host picked on the device; no picker opens. A folder that is not empty is overwritten only when the user confirms it, as before. `'browser'` without the browser's folders rejects with `unsupported` before `prepareFiles` runs. Without `destination`, `directory` and `location` work as before.
- `copyToFolder({destination, title, prepareFiles})` writes a project folder and does not open it (Save a Copy): the open project, `directory`, `root` and `location` stay, and `followProjectFolder` listeners are not called. It calls `collectEdits` and then `prepareFiles`, writes with `createProjectFolder`, and resolves with the folder written. `'browser'` makes a new folder named `title`, removed again when nothing is written. A folder on the device that is not empty is overwritten only when the user confirms it; when the user declines or `current()` turns false, it resolves with `null` and writes nothing. The open project folder itself and its `root` (compared with `isSameEntry`) are refused with `conflict` before anything is asked or written; Save writes there.
- `pickEmptyFolder({locale, id})` opens the device's folder picker (`showDirectoryPicker({id, mode: 'readwrite'})`, `id` defaults to `turbowarp-plus-project-folder`) and resolves with the folder when it is empty. It resolves with `null` when the user cancelled, and when the folder is not empty, which a modal dialog tells in `locale`: “Cannot Use This Folder” with “Choose an empty folder.”. The dialog is the same `<dialog>` as the not-project one, with `data-project-folder-error="not-empty"`, and the call resolves once it closes. Call it while handling the user's click, because the browser opens the picker only then. Where the browser cannot pick folders on the device it rejects with `unsupported`.
- `renameCurrentBrowserFolder(title)` gives the open folder the title in the list of folders kept in this browser (`browserProjects.find` and `rename`) and resolves with `true`. It resolves with `false` and changes nothing when no folder is open or the open folder is on the device, whose name the browser cannot change.
- `location` is where the open folder is: `browser` for a folder kept in this browser, `device` for another, and `null` while none is open. `locations` lists where new folders can be made, as `followProjectFolder` reports it.

A host that had its own helpers replaces them like this:

| Host helper | Replacement |
| --- | --- |
| `createFolder(…, destination)` with a new browser folder made and removed by the host | `createFromSnapshot({destination, title, prepareFiles, collectEdits, current})` |
| Save a Copy writing with `createProjectFolder` into a picked or new browser folder | `copyToFolder({destination, title, prepareFiles, collectEdits, current})` |
| A picker that refuses a folder that is not empty | `pickEmptyFolder({locale})` |
| `{browser, device}` from the host's own checks | `locations.includes('browser')`, `locations.includes('device')` |
| `browserProjects.find(root)` and `rename` after the title changes | `renameCurrentBrowserFolder(title)`; `false` means the folder keeps its name |

### Snapshot workflows

`createFolderSnapshotWorkflows({folder, view, locale, unpackProject, flushEdits, confirm})` from `@kubohiroya/turbowarp-plus-editor-project-folder/snapshot-workflows` bundles the steps a host runs to turn the open project into a project folder: `folder` is what `mountProjectFolder` returned, `view` the window (its `showDirectoryPicker` is used when present), and `unpackProject(sb3Bytes)` the host's unpacker (sb3-toolchain), which returns `{files, warnings}`. It returns `{unpackProject, createFolder, copyFolder, folderLocation, locations, pickEmptyFolder}`.

- `unpackProject(serialize, current)` serializes the project, unpacks it, and asks once, with the paths as `details`, before leaving out files that cannot be unpacked. It throws an `AbortError` if the user declines or `current()` turns false.
- `createFolder(serialize, current, title?, destination?)` is `createFromSnapshot` on the unpacked files and resolves with whether the folder opened.
- `copyFolder(serialize, current, title?)` is Save a Copy: `copyToFolder` into a new browser folder, or into a folder chosen with the picker (`id: 'turbowarp-plus-project-folder'`). It resolves `false` when cancelled.
- `folderLocation` is `'browser'` when the browser has storage but no picker, otherwise `'device'`; `locations` says whether each destination is available; `pickEmptyFolder(locale)` is `folder.pickEmptyFolder`, present only where device folders are. Without `unpackProject`, `createFolder` and `copyFolder` are `undefined`.

## Breaking change after 0.17.0: the project is at the folder's root

0.16.0 opened the `project` folder of a chosen folder that had no project of its own, as in a repository made by Project Starter. That fallback is removed: one Git repository holds one project, at its root.

- A repository with its project in `project/` is not a project folder any more. Opening it shows the error dialog. Move the project files to the repository root, or open the `project` folder itself.
- A folder kept in the browser with the old layout (its entry has `projectPath: 'project'`) is opened at its stored folder like any other, so it shows the error dialog too. The package has no migration: export it as a ZIP to keep it, and open its `project` folder as a folder on the device, or build it into an SB3 with sb3-toolchain and save that as a new folder in the browser.
- `root` is the project folder itself unless a host passes `root` to `openDirectory`.
- `OpenResult` has the new value `'not-project'`. A host that compared the result with `'opened'` and `'cancelled'` only should handle it.

## Actor state documents

Actor state documents ([`turbowarp-plus-editor-actor-state`](https://github.com/kubohiroya/turbowarp-plus-editor-actor-state)) are kept as one YAML file each, `actor-states/<name>.yml` (see [sb3-toolchain source format v1](https://github.com/kubohiroya/sb3-toolchain/blob/main/docs/source-format-v1.md)). `project.source.json` holds only the reference `directory:actor-states` in `extensionStorage.twplusactorstate.files`.

- **Opening** reads the files in `actor-states/` in path order and puts them back into the project's storage for the VM. A folder with files there but no reference, or with a file the extension cannot name or that is not UTF-8, is not opened.
- **Saving** writes the VM's documents to their files, only the ones that changed, and deletes the file of a document the project no longer has. The first document creates `actor-states/` and writes the reference into `project.source.json`.
- **A change outside the Editor** to a file in `actor-states/`, or a file added or removed there, is a structural change that waits for **Reload Whole Project**. A save never overwrites a file changed outside the Editor.

## Block palette settings

TurboWarp Plus Editor now saves block palette settings in its screen state (`.tw-plus/workspace.json`). Reading and writing format 2, described here, stays for project folders made before that.

A source format 2 folder keeps per-sprite and stage block palette settings in `block-palette.json` (see [sb3-toolchain source format v2](https://github.com/kubohiroya/sb3-toolchain/blob/main/docs/source-format-v2.md)). Opening the folder turns each `block-palette:block-palette.json` comment reference in `project.source.json` back into the palette comment text an SB3 has, and the VM loads that.

Saving moves the VM's palette comments into `block-palette.json` and puts the references back in `project.source.json`. A renamed sprite keeps its settings under the new name. A change to palette settings alone writes only `block-palette.json`. A project with settings is saved as format 2, and one without as format 1: moving to format 2 writes `block-palette.json` first, and moving back deletes it after `sb3-source.json` and the project file are written. The conversion uses sb3-toolchain's browser functions, so the files match what the toolchain's `build` and `import` produce, byte for byte.

A change to `block-palette.json` outside the Editor is a structural change that waits for **Reload Whole Project**. Folders of other format versions, or whose `sb3-source.json`, `block-palette.json` and references disagree, are not opened.

## Extensions

References to embedded extensions are restored as data URLs when a folder opens, from the contents of `extensions/<id>.js` and the manifest. Custom extensions given by URL are also loaded through the Editor's existing review screen. Project folders that contain a `turboWarpPlus` manifest or custom fonts are not supported. See [Editor issue #496](https://github.com/kubohiroya/turbowarp-plus-editor/issues/496).

Saving writes changed scripts, then extension manifests, then the project file, and deletes files that are no longer referenced last. Unchanged scripts and extension manifests keep their bytes. When a replacement removes a `source` and its matching API manifest, the affected IDs are reported on save. Bundle settings that fall below two entries are deleted. Because module bundles need managed npm modules, an extension that loses its `source` in a replacement is also removed from the settings.

To roll back, return the Editor's dependencies to project-folder 0.6.0 and security-dialog 0.8.8 and rebuild. Saved folders can be built into an SB3 with `sb3-toolchain build`.

## Folder explorer

The `./explorer` entry (`@kubohiroya/turbowarp-plus-editor-project-folder/explorer`) is a tree of a folder for the Editor's side panel, built on [Headless Tree](https://headless-tree.lukasbach.com/), which is bundled. It renders with the host's React 16.14–18 (an optional peer dependency); the main entry does not use React.

- `ProjectFolderExplorer` shows `directory` (a project folder or a repository root). Folders load when expanded and sort before files, and `.git` and `.tw-plus` are hidden. The expanded folders and the selected entry of each folder are kept for the page, so the tree comes back as it was when the side panel shows it again. Arrow keys, Home and End move and expand; Enter, Space or a click on a file calls `onOpen({path, name, kind})`. Props: `directory`, `locale` (`ja…` for Japanese, otherwise English), `descriptions` and `marks` (Git status: `added`, `modified`, `deleted` or `untracked`), both keyed by the path relative to `directory`, `onOpen` and `label` (the tree's accessible name). A folder that cannot be read shows a message in the tree.
- `renderProjectFolderExplorer(createElement, {vm, locale, marks})` renders that explorer on the project folder open for `vm`, for the Editor's side panel, with descriptions from the folder's `project.source.json` and `sb3-source.json` (read again after each save). `marks(directory, update)` follows marks for the directory and returns the function that stops it, such as the Git package's `followChangeMarks`. With no folder open it offers **Open Folder…**; it renders nothing while no project folder is mounted for `vm`. `followProjectFolder(vm, listener)` calls `listener(folder, directory, root)` with the mounted folder, its open directory and the folder the user chose for it (`root`, as above) as they change; `directory` and `root` are `null` while no folder is open.
- Each row has an icon drawn in the text color: an open or closed folder, project data (`project.source.json`, `sb3-source.json`), JSON, image, sound, code (`.js`, `.mjs`, `.ts`), text (`.md`, `.txt`) or another file. Images (`.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.bmp`, `.webp`) show a thumbnail once their row is on screen; files over 2 MiB, and images that cannot be read, keep the icon. Thumbnails are decorative `<img>` elements from object URLs, which are revoked when the row goes away.
- `describeProjectFolder(project, locale, {manifest, folder})` builds `descriptions`: what `project.source.json`, `sb3-source.json` and `embedded-extensions.json` (and `block-palette.json` in format 2) are, and which costumes, backdrops and sounds use each asset file. `manifest` supplies `assetsDirectory`; `folder` is the project folder's path under the tree's root.

- `renderProjectFolderExplorer` also accepts these props. Without `mutate`, `git` and `openFile`, the bare `ProjectFolderExplorer` only reads.
  - `query`: a search by file name or relative path, case-insensitive. While it is non-empty, the matching files replace the tree in a list headed "Matching files" ("No matching files." when there are none). `explorerSearchLabel(locale)` gives the placeholder for the search box that the host draws.
  - `openFile(request)`: called when a file is opened with Enter, Space or a click, with a `FilePreviewRequest` (`reference`, `filename`, `title`, `transient: true`, `mount(element, close, onSaveAvailable)`) for the host to show as a tab. Return `false` when the layout has no file tabs; the panel then says "File tabs are unavailable in this editor layout." The tab shows images (`apng`, `avif`, `bmp`, `gif`, `ico`, `jpg`, `jpeg`, `png`, `svg`, `webp`), audio (`aac`, `aif`, `aiff`, `flac`, `m4a`, `mp3`, `oga`, `ogg`, `opus`, `wav`) and video (`m4v`, `mov`, `mp4`, `ogv`, `webm`) in the browser's own viewer and players, and any other UTF-8 text file in the editor described in [Editing files](#editing-files). Anything else says "This file cannot be previewed."
  - `fileStatuses(directory, update)`: reports `{change, staged, revision}` for each path. A staged file is bold; `revision` (`committed`, `pushed` or `merged`) colors the name blue, purple or green. `followFileEdits(directory, update)` reports the paths with unsaved text edits in open file tabs, which get a ` *` after the name.
  - `readBaseline(directory, path, limit)`: reads the file as it is in the latest commit, for the diff view of the text editor. It resolves with `null` when the host has no Git repository for the file.
  - `git` (`{change('stage' | 'unstage', entry, isCurrent), refresh()}`, followed with `FollowExplorerGit`): adds **Stage in Git** and **Unstage in Git** to a row's menu.
- Changing files. The explorer that `renderProjectFolderExplorer` draws can write to the folder through the open project folder session (`mutate`); it refuses while the session is saving or has changed folder, and asks for write permission first.
  - Right-click a row, or press the Menu key or Shift + F10 on it, for the menu: **Create New Folder** (on a folder), **Rename…** and **Delete…** (which asks first; a folder goes with its contents), and the Git items above.
  - Drag a row onto a folder to move it. Folders the row cannot go into, such as its own subfolders, are dimmed.
  - Drop files or folders from the OS onto a folder row, or onto the tree's empty area for the project folder itself, to copy them in. Dropping on a file row copies into its folder.
  - A name must not be empty, `.` or `..`, contain `/` or `\`, or be `.git` or `.tw-plus`; an existing name is never overwritten. A move or a folder copy is verified against the source before the original is removed; if the original cannot be removed, the copy stays and the panel says so.

## Editing files

A text file of the project folder opens in an existing work tab and is edited there (Editor [#532](https://github.com/kubohiroya/turbowarp-plus-editor/issues/532), [#673](https://github.com/kubohiroya/turbowarp-plus-editor/issues/673)). The tab is named after the file. **Normal view** and **Diff view** are a capsule switch that shows the current choice (the arrow keys also switch). **Save file** and **Edit in VSCode** carry icons and float at the top right. Save is enabled only while this tab's file has unsaved changes (Ctrl/Cmd + S does the same). Unsaved notices and errors appear at the bottom left without shrinking the editor, and a successful save shows "Saved." for four seconds.

- Files are UTF-8 text up to 4 MiB with no control characters; a larger file says "This text file is too large to open (4 MiB limit)". Syntax is highlighted by extension: `js` `mjs` `cjs` `jsx` `ts` `mts` `cts` `tsx`, `json` `jsonc`, `yaml` `yml`, `md` `markdown`, `html` `htm`, `css`, `xml`, `py`, `sh` `bash`.
- **Diff view** compares the file with its latest commit, as a split view with **Changes only** or **Full file**, and **Reload latest commit**. It needs the host's `readBaseline`; it says why when there is no Git repository, no commit yet, or the file is not in the commit, and notes when only line endings or the UTF-8 BOM differ.
- A save refuses to overwrite a file that changed outside the tab; the edits stay in the tab, and reopening the file loads the current version. Closing the tab, or leaving the page, asks about unsaved edits.
- **Edit in VSCode** is available when the Editor is opened from the local companion (see the document editor's companion host). The tab's content goes to the companion as a working copy, so it works the same on a real folder and on OPFS. While VSCode has it, this tab's views, minimap and buttons are disabled. After saving in VSCode, **Finish and import edits** brings the result into the tab (it asks first if the tab changed too), and **Save file** writes it to the folder; **Finish without importing** keeps the tab as it was. JSON and YAML work with the existing companion; other text needs a companion whose `config.formats` includes `text`. Without the companion the button is disabled. The working copy is kept in the helper process.
- The OPFS support applies to the storage of the Editor opened from the companion's URL. The OPFS storage differs between the usual distribution site and the companion, so the OPFS you already work in on the distribution site is not shared directly, and an Editor opened from that site cannot use external editing. A cross-origin connection for editing externally while keeping the usual distribution site open is not part of this implementation.
- A minimap at the bottom right shows the whole file and the visible range. Click or drag to move; with focus, the arrow keys, Page Up/Page Down and Home/End scroll. It follows edits, scrolling, resizing and showing the tab again, and is hidden in the diff view.

To roll back, revert this UI change and rebuild the package and the Editor. There is no file format change or data migration. `node --test test/text-file.browser.js` runs the headless checks. For the integration check with the real companion and OPFS, set `TWPF_COMPANION_HOST` to the absolute path of the document editor's `node/host.ts` and run the same command; it replaces the VSCode launch, shows no OS window, and checks reading and writing JSON and Markdown working copies, locking the tab, importing and saving to OPFS.

## External changes

When the host passes `host.blockReload`, the package checks the open folder every two seconds while the page is visible, when the window regains focus, and on `FileSystemObserver` notifications where the browser supports them. A notice appears when the folder changed outside the Editor.

**File → Check for External Changes** compares the contents of the open project folder. It detects overwrites that keep the same size and modification time and follows the usual conditions for applying or holding changes. It also checks workspace settings when the host supports applying external workspace changes and the Editor has no unsaved edits. Hosts can run the same check with `checkForExternalChanges()` on the result of `mountProjectFolder`. It reports `changed`, `unchanged`, or `unavailable`.

| Editor state | Behavior |
| --- | --- |
| No unsaved edits, project stopped | Once the file has stayed the same across two checks, changes to the scripts of existing sprites and the stage are applied in place. Value and position changes keep every block. Added, removed or reconnected blocks replace only the scripts they belong to, when the host passes `blockReload.deserializeBlocks`. Existing costumes and sounds can also be replaced in place under the conditions below. |
| Project running | The change is held. Eligible in-place changes apply when the project stops. |
| Unsaved edits | The edits are kept. When the host passes `blockReload.compareChanges`, **Compare and Choose…** shows your unsaved edits next to the folder's changes, and the edits are replaced only if you choose **Discard Edits and Load from Folder**. Without it, **Discard Edits and Reload…** asks before replacing them. |
| Other changes: targets, variables, comments, blocks that need a variable or an extension the project lacks, asset additions, removals or reordering, the manifest or extensions | **Reload Whole Project** reads the folder again with the same checks as opening it. This is never automatic. |
| Incomplete write, such as truncated JSON or an asset/reference mismatch | The notice waits and checks again shortly. A persistent asset mismatch shows the reason and offers a validated whole-project reload. |

When the host passes `blockReload.assetLoaders`, a costume or sound can be replaced in an existing slot on the same stage or sprite. The names and order must match, the rest of the project must match, and the references, archive listing and asset hashes must agree. The replacement also has to load in the VM and match the live target and its previous asset. A failed decode, including audio reduced to the one-sample placeholder, shows the reason and offers **Reload Whole Project**. A disk or target change during loading holds the replacement, and a commit failure restores the original assets.

Script replacements are checked against the VM before any change. If the VM fails part way, every target is restored and the change waits for **Reload Whole Project**. Pass `autoReload: false` to `mountProjectFolder` to keep every reload behind the button. Normal automatic checks use file size and modification time. When the manual check finds a change, follow-up checks and the final check before a partial reload also compare file contents. Saving compares the bytes on disk and refuses to overwrite a folder that changed.

## Development

Use Node.js 26, then run `npm ci` and `npm test`. Vite builds the JavaScript library, and TypeScript emits the declarations. `npm pack` creates a tarball for host integration checks. `npm run test:browser` runs the folder's external changes against a real VM and workspace in Chromium on the minimal editor runtime (`@kubohiroya/turbowarp-plus-editor-test-runtime`), with the Editor's pinned VM and Scratch Blocks and without building the Editor. It also renders the explorer with React 16.14 over a real temporary folder; set `TWPF_EXPLORER_SCREENSHOT` to a file path to save a screenshot of it. Project folders in the browser are created, saved, reopened, exported as a ZIP and deleted in Chromium with the folder picker removed and in WebKit; install WebKit with `npx playwright install webkit`. The ZIP unit test and the export check read the archive with Python's `zipfile` (`python3`).

The Editor's headless integration test uses an actual disk directory and substitutes the picker interaction. To verify the native picker separately, open a disposable sb3-toolchain v1 project with **File → Open Folder…**, accept read/write access, edit a standard block, and select **File → Save to Project Folder**. Check that `project.source.json` changed in the chosen directory and reopen the same folder to confirm the edit.

The initial source was extracted from [TurboWarp Plus Editor at d14d065](https://github.com/kubohiroya/turbowarp-plus-editor/tree/d14d0659f77f37328c855ecfeeae0927d81ae81a/packages/editor-project-folder) under MPL-2.0.

## Release

`.github/workflows/release.yml` publishes to npm. Push a `v<version>` tag that names the
`package.json` version on a `main` commit: the workflow runs the tests, packs the archive, attaches it
to the GitHub Release, publishes it to npm and points `latest` and `next` at it. It authenticates with
npm Trusted Publishing (OIDC), not a token, and publishes with provenance. The npm settings name this
workflow file, so rename both together.

### Snapshot workflows (0.22.3)

`./snapshot-workflows` handles the identity of the unpacked project, the check for missing files, and folder creation, copying and cancellation. The host passes the distribution's values and the native callbacks. For provenance, dependency order and rollback, see the [migration record](EDITOR-MIGRATION.md).
