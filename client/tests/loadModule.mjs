import { after } from 'node:test'
import { createServer } from 'vite'

/** Loads TypeScript files of the app, by their path below `client`. Call it in `before`. */
export const loadModules = async (...paths) => {
  const server = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom',
  })
  after(() => server.close())
  return Promise.all(paths.map((path) => server.ssrLoadModule(path)))
}
