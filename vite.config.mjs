import { defineConfig, loadEnv } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// API path prefixes the app calls (see src/api/musiql.js).
const API_PATHS = [
    'album', 'artist', 'external', 'library', 'like', 'log', 'login',
    'report', 'sample', 'search', 'serve', 'skips', 'upload',
];

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), 'VITE_');
    // Dev only: forward API calls to the backend so the browser sees one origin
    // (no CORS preflight). Leave VITE_MUSIQL_API_URL empty to use this.
    const target = env.VITE_API_PROXY_TARGET || 'http://localhost:8000';

    return {
        plugins: [svelte()],
        build: {
            outDir: 'dist',
        },
        server: {
            proxy: Object.fromEntries(
                API_PATHS.map((p) => [`/${p}`, { target, changeOrigin: true }]),
            ),
        },
    };
});
