// SPDX-License-Identifier: MPL-2.0
import {collapsePalette, collapseStates, encodePalette, equal, expandPalette, expandStates, hasOriginRecords,
    paletteFile, planExtensionSave, projectAssets, projectChanges, sameBytes} from './source.js';
import type {FolderSource, Project, TargetIdentity} from './source.js';

/** Compute the same files for the Git preview and for a save, without reading the VM or writing to disk. */
export function planFolderSave(source: FolderSource, baseline: Project, edited: Project, identity?: TargetIdentity) {
    // Edits apply to the project as the VM saw it, with palette comments in full, so that a renamed sprite keeps
    // its settings. The comments then move back to block-palette.json for the folder.
    // Actor state documents likewise move back to their files in actor-states/.
    const expanded = projectChanges(expandStates(expandPalette(source.project, source.palette), source.stateBytes),
        baseline, edited, identity);
    const paletteCollapsed = expanded ? collapsePalette(expanded) : null;
    const statesCollapsed = paletteCollapsed ? collapseStates(paletteCollapsed.project) : null;
    const collapsed = paletteCollapsed && statesCollapsed ? {project: statesCollapsed.project, document: paletteCollapsed.document} : null;
    const states = statesCollapsed ? statesCollapsed.files : source.stateBytes;
    const stateWrites = [...states].filter(([name, bytes]) => {
        const previous = source.stateBytes.get(name);
        return !previous || !sameBytes(previous, bytes);
    });
    const stateRemoved = [...source.stateBytes.keys()].filter(name => !states.has(name));
    // A change to palette settings alone leaves the project file as it was.
    const result = collapsed && !equal(collapsed.project, source.project) ? collapsed.project : null;
    const palette = collapsed ? collapsed.document : source.palette;
    const paletteBytes = palette ? encodePalette(palette) : null;
    const previousPalette = source.files.get(paletteFile) ?? null;
    const paletteChanged = paletteBytes === null ? previousPalette !== null :
        previousPalette === null || !sameBytes(paletteBytes, previousPalette);
    const extensionSave = planExtensionSave(source, result ?? source.project);
    const needed = projectAssets(extensionSave.project);
    const added = [...needed].filter(([name]) => !source.bytes.has(name));
    const removed = [...source.bytes.keys()].filter(name => !needed.has(name));
    // The manifest changes with the asset list, when the folder moves between format 1 and 2, and when the last
    // origin record of an extension goes with the code it was for.
    const manifestChanged = (hasOriginRecords(source.embedded) && !hasOriginRecords(extensionSave.embedded)) || added.length > 0 || removed.length > 0 || (paletteBytes === null) !== (previousPalette === null);
    return {result, extensionSave, added, removed, palette, paletteBytes, paletteChanged, manifestChanged, states, stateWrites, stateRemoved};
}
