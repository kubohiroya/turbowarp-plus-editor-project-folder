import assert from 'node:assert/strict';

/** Stack a host dialog over a package dialog in its own document. */
export async function checkHostDialog(locator) {
    const nested = await locator.evaluate(parent => {
        const opener = parent.querySelector('button:not([disabled])');
        opener.focus();
        const host = globalThis.createHostDialog(document, {title: 'Host', closeLabel: 'Close'});
        host.showModal();
        const labels = [parent, host.dialog].every(dialog => {
            const heading = dialog.querySelector('h2');
            return Boolean(heading) && heading === document.getElementById(dialog.getAttribute('aria-labelledby'));
        });
        host.close();
        host.dialog.remove();
        return {labels, restored: document.activeElement === opener};
    });
    assert.deepEqual(nested, {labels: true, restored: true});
}
