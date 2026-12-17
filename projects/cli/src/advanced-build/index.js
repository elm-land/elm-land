// The opt-in "advanced build": steps that run on dist after the Vite build.
//
//   modulepreload  adds <link rel="modulepreload"> for the code-split JS chunks
//   prerender      captures the <body> Elm renders for some routes in headless
//                  Chrome into dist/<route>/index.html, optionally with the CSS
//                  that markup uses inlined (Beasties)
//
// Configured under "app.build.advanced" in elm-land.json; nothing runs without it.
// puppeteer and beasties are optional peer dependencies, loaded only when needed.
//
//   Collect   loadPeers, runAdvancedBuild   (IO)
// The Boundary (the terminal message) is in effects.js.

import fs from 'fs/promises'
import path from 'path'
import url from 'url'
import { createRequire } from 'module'
import { routeToOutputPath } from './config.js'
import { preloadChunks, addModulepreloadHints, injectBody } from './html.js'
import { serveDist } from './server.js'
import { captureRoutes } from './capture.js'
import { AdvancedBuildError } from './errors.js'

export { validateAdvancedConfig, describeConfigProblems } from './config.js'
export { AdvancedBuildError, describeAdvancedBuildError } from './errors.js'

/**
 * The JS chunks of the RollupOutput (or list of them) vite.build returns.
 *
 * @param {any} output
 * @returns {import('./html.js').BundleChunk[]}
 */
export const bundleChunks = (output) =>
  (Array.isArray(output) ? output : [output])
    .flatMap(item => (item && item.output) || [])
    .filter(item => item.type === 'chunk')
    .map(({ fileName, isEntry, imports, dynamicImports }) =>
      ({ fileName, isEntry: !!isEntry, imports: imports || [], dynamicImports: dynamicImports || [] }))

// True when the error says the package itself is not installed, not that
// something inside it failed to load
const isMissingPackage = (error, name) =>
  !!error &&
  (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_MODULE_NOT_FOUND') &&
  new RegExp(`['"]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"/]`).test(String(error.message))

const resolveFrom = (base, name) => {
  try {
    return createRequire(base).resolve(name)
  } catch (error) {
    if (isMissingPackage(error, name)) return null
    throw error
  }
}

// The project's own copy first, then one installed next to elm-land
const importPeer = async (name, projectDir) => {
  for (let base of [path.join(projectDir, 'package.json'), import.meta.url]) {
    let resolved = resolveFrom(base, name)
    if (resolved) {
      try {
        return await import(url.pathToFileURL(resolved).href)
      } catch (error) {
        throw new AdvancedBuildError(`${name} is installed but failed to load:\n${error && error.message}`, { kind: 'step', step: `loading ${name}` })
      }
    }
  }
  throw new AdvancedBuildError(`could not find ${name}`, { kind: 'missing-peer', name })
}

const pickExport = (module, isIt) =>
  [module, module && module.default, module && module.default && module.default.default].find(isIt)

/**
 * Loads the optional packages the plan needs, before anything is built.
 *
 * @param {import('./config.js').AdvancedPlan} plan
 * @param {string} projectDir
 * @returns {Promise<{ puppeteer: any, Beasties: any }>}
 */
export const loadPeers = async (plan, projectDir) => {
  let peers = { puppeteer: null, Beasties: null }
  if (plan.prerender) {
    peers.puppeteer = pickExport(await importPeer('puppeteer', projectDir), (m) => m && typeof m.launch === 'function')
    if (plan.prerender.criticalCss) {
      peers.Beasties = pickExport(await importPeer('beasties', projectDir), (m) => typeof m === 'function')
    }
  }
  return peers
}

const kb = (text) => (Buffer.byteLength(text) / 1024).toFixed(1) + ' KB'

// Hrefs are "/" + the bundle's dist-relative file name; elm-land builds with
// Vite's default base "/"
const modulepreload = ({ shell, exclude, bundle }) => {
  let chunks = preloadChunks(bundle, exclude)
  let { html, added } = addModulepreloadHints(shell, chunks.map(fileName => `/${fileName}`))
  return { html, line: `modulepreload: ${added.length} chunk${added.length === 1 ? '' : 's'} hinted in dist/index.html` }
}

const prerender = async ({ shell, prerender, peers, distDir, projectDir }) => {
  let lines = []
  try {
    injectBody(shell, '')
  } catch (_) {
    throw new AdvancedBuildError('dist/index.html has no empty <body> to prerender into', { kind: 'step', step: 'prerender' })
  }
  if (prerender.shell) {
    let shellFile = path.join(distDir, ...prerender.shell.split('/'))
    await fs.mkdir(path.dirname(shellFile), { recursive: true })
    await fs.writeFile(shellFile, shell)
    lines.push(`kept the SPA shell in dist/${prerender.shell}`)
  }

  let server = await serveDist({ distDir, projectDir, shell, files: prerender.files, routes: prerender.routes })
  let bodies
  try {
    bodies = await captureRoutes({ puppeteer: peers.puppeteer, prerender, port: server.port })
  } finally {
    await server.close()
  }

  let beasties = prerender.criticalCss
    ? new peers.Beasties({
      path: distDir,
      publicPath: '/',
      preload: 'swap',
      pruneSource: false,
      reduceInlineStyles: false,
      inlineFonts: false,
      logLevel: 'warn'
    })
    : null

  for (let route of prerender.routes) {
    let output = routeToOutputPath(route)
    let html = injectBody(shell, bodies[route])
    if (beasties) {
      try {
        html = await beasties.process(html)
      } catch (error) {
        throw new AdvancedBuildError(`inlining the critical CSS failed: ${error && error.message}`, { kind: 'prerender', route })
      }
    }
    let file = path.join(distDir, ...output.split('/'))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, html)
    lines.push(`prerendered "${route}" into dist/${output} (${kb(html)}${beasties ? ', critical CSS inlined' : ''})`)
  }
  return lines
}

/**
 * Runs the steps on dist in order: modulepreload, then prerender, so the
 * shell and the prerendered pages both carry the hints.
 *
 * @param {{ plan: import('./config.js').AdvancedPlan, peers: { puppeteer: any, Beasties: any },
 *           bundle: import('./html.js').BundleChunk[], distDir: string, projectDir: string }} options
 * @returns {Promise<string[]>}  one line per thing done
 */
export const runAdvancedBuild = async ({ plan, peers, bundle, distDir, projectDir }) => {
  let lines = []
  let indexFile = path.join(distDir, 'index.html')
  let shell = await fs.readFile(indexFile, 'utf-8')

  if (plan.modulepreload) {
    let result = modulepreload({ shell, exclude: plan.modulepreload.exclude, bundle })
    shell = result.html
    await fs.writeFile(indexFile, shell)
    lines.push(result.line)
  }

  if (plan.prerender) {
    lines.push(...await prerender({ shell, prerender: plan.prerender, peers, distDir, projectDir }))
  }

  return lines
}
