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
import { findEntryChunk, selectPreloadChunks, addModulepreloadHints, injectBody } from './html.js'
import { serveDist } from './server.js'
import { captureRoutes } from './capture.js'
import { AdvancedBuildError } from './errors.js'

export { validateAdvancedConfig, describeConfigProblems } from './config.js'
export { AdvancedBuildError, describeAdvancedBuildError } from './errors.js'

// The project's own copy first, then one installed next to elm-land.
const importPeer = async (name, projectDir) => {
  for (let base of [path.join(projectDir, 'package.json'), import.meta.url]) {
    try {
      let resolved = createRequire(base).resolve(name)
      return await import(url.pathToFileURL(resolved).href)
    } catch (_) { }
  }
  try {
    return await import(name)
  } catch (_) {
    throw new AdvancedBuildError(`could not load ${name}`, { kind: 'missing-peer', name })
  }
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

const modulepreload = async ({ shell, exclude, distDir }) => {
  let entry = findEntryChunk(shell)
  if (!entry) {
    throw new AdvancedBuildError('dist/index.html has no <script type="module" src="/assets/...">', { kind: 'step', step: 'modulepreload' })
  }
  let assets = await fs.readdir(path.join(distDir, 'assets')).catch(() => [])
  let chunks = selectPreloadChunks(assets, entry, exclude)
  let { html, added } = addModulepreloadHints(shell, chunks.map(chunk => `/assets/${chunk}`))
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
    await fs.writeFile(path.join(distDir, ...prerender.shell.split('/')), shell)
    lines.push(`kept the SPA shell in dist/${prerender.shell}`)
  }

  let server = await serveDist({ distDir, projectDir, shell, files: prerender.files })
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
 *           distDir: string, projectDir: string }} options
 * @returns {Promise<string[]>}  one line per thing done
 */
export const runAdvancedBuild = async ({ plan, peers, distDir, projectDir }) => {
  let lines = []
  let indexFile = path.join(distDir, 'index.html')
  let shell = await fs.readFile(indexFile, 'utf-8')

  if (plan.modulepreload) {
    let result = await modulepreload({ shell, exclude: plan.modulepreload.exclude, distDir })
    shell = result.html
    await fs.writeFile(indexFile, shell)
    lines.push(result.line)
  }

  if (plan.prerender) {
    lines.push(...await prerender({ shell, prerender: plan.prerender, peers, distDir, projectDir }))
  }

  return lines
}
