import {defineConfig, esmExternalRequirePlugin} from 'vite';

export default defineConfig({
    build: {
        // The pinned Scratch GUI still parses the library with Webpack 4.
        target: 'es2017',
        // Leave class bindings intact for Webpack 4's scope hoisting and final minification.
        minify: false,
        license: {fileName: 'THIRD_PARTY_NOTICES.md'},
        lib: {
            entry: {'snapshot-workflows': 'src/snapshot-workflows.ts', index: 'src/index.ts', explorer: 'src/explorer.tsx'},
            formats: ['es'],
            fileName: (_format, name) => `${name}.js`
        },
        rolldownOptions: {
            // Installed with this package: it carries the notices of the editors inside it.
            external: ['@kubohiroya/turbowarp-plus-editor-media-editor'],
            // The explorer renders with the host's React; Headless Tree is bundled.
            plugins: [esmExternalRequirePlugin({external: ['react', 'react-dom']})],
            // The dialog frame comes from the windows package, whose entry also holds its React components. Its modules
            // have no side effects, so the entries without React leave those components, and React, out.
            treeshake: {moduleSideEffects: id => !id.includes('/@kubohiroya/turbowarp-plus-editor-windows/')},
            // Code both entries use; it never imports React.
            output: {chunkFileNames: 'shared-[hash].js'}
        }
    }
});
