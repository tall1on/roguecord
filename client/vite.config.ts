import {defineConfig} from 'vite'
import vue from '@vitejs/plugin-vue'
import checker from "vite-plugin-checker";

const EMOJI_CACHE_CONTROL_HEADER = 'public, max-age=31536000, immutable'

const addEmojiCacheHeader = (req: { url?: string }, res: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    if (req.url && /\.svg(?:\?.*)?$/i.test(req.url)) {
        res.setHeader('Cache-Control', EMOJI_CACHE_CONTROL_HEADER)
    }

    next()
}

// Second line of defence against injected markup: no inline scripts or event handlers. Guild servers,
// media and embeds can be on any host, so only code is limited to what this build ships.
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self' blob: 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    'img-src * data: blob:',
    'media-src * data: blob:',
    'connect-src * ws: wss: data: blob: ipc:',
    'frame-src https:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'"
].join('; ')

// https://vite.dev/config/
export default defineConfig({
    optimizeDeps: { exclude: ['@dtelecom/vodozemac-wasm'] },
    clearScreen: false,
    envPrefix: ['VITE_', 'TAURI_'],
    server: {
        port: 1420,
        strictPort: true,
        host: process.env.TAURI_DEV_HOST || undefined,
        // The rules for permissions and for the text of messages are shared with the server.
        fs: { allow: ['.', '../server/src/permissions.ts', '../server/src/messageText.ts'] }
    },
    build: {
        target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
        minify: process.env.TAURI_DEBUG ? false : 'oxc',
        sourcemap: !!process.env.TAURI_DEBUG
    },
    plugins: [
        vue(),
        checker({
            vueTsc: true,
        }),
        {
            name: 'roguecord-content-security-policy',
            // The dev server and its overlay rely on inline scripts.
            apply: 'build',
            transformIndexHtml: () => [{
                tag: 'meta',
                attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
                injectTo: 'head-prepend'
            }]
        },
        {
            name: 'roguecord-no-foreign-fonts',
            enforce: 'pre',
            // The emoji picker would ask Google for fonts it does not need. The policy above blocks them, with an error each.
            transform: (code, id) => id.includes('vue3-twemoji-picker-final') && /\.css(\?|$)/.test(id)
                ? { code: code.replace(/@font-face\s*\{[^}]*\}/g, ''), map: null } : undefined
        },
        {
            name: 'roguecord-emoji-cache-headers',
            configureServer(server) {
                server.middlewares.use('/svg', addEmojiCacheHeader)
            },
            configurePreviewServer(server) {
                server.middlewares.use('/svg', addEmojiCacheHeader)
            }
        }
    ]
})
