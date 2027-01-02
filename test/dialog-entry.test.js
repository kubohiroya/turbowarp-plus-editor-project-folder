import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {test} from 'node:test';

test('built folder code uses the host dialog entry and can load without React', async () => {
    const scripts = readdirSync('dist').filter(file => file.endsWith('.js')).map(file => readFileSync('dist/' + file, 'utf8'));
    for (const script of scripts) assert.doesNotMatch(script, /tw-plus-dialog-title-/);
    const seen = new Set();
    const hooks = registerHooks({resolve(specifier, context, next) {
        assert.doesNotMatch(specifier, /^react(?:-dom)?(?:\/|$)/);
        seen.add(specifier);
        return next(specifier, context);
    }});
    try {
        await import('../dist/index.js');
        assert.ok(seen.has('@kubohiroya/turbowarp-plus-editor-windows/dialog'));
    } finally {
        hooks.deregister();
    }
    assert.match(readFileSync('dist/explorer.js', 'utf8'), /from ["']@kubohiroya\/turbowarp-plus-editor-windows["']/);
});
