// Reads "app.build.advanced" from elm-land.json into a plan, with defaults.
//
// Strata:
//   Value     AdvancedPlan     { modulepreload: { exclude } | null,
//                                prerender: { routes, shell, waitFor, remove,
//                                             hostname, files, criticalCss, noSandbox } | null }
//             ConfigProblem    { key, message }
//   Port      Colors           { cyan, pink }: (text) => text
//   Promote   routeToOutputPath, isInsideProject, validateAdvancedConfig,
//             describeConfigProblems  (pure)

import net from 'net'
import path from 'path'

/**
 * @typedef {{ exclude: string[] }} ModulepreloadPlan
 * @typedef {{ routes: string[], shell: string | null, waitFor: string | null, remove: string[],
 *             hostname: string, files: Record<string, string>, criticalCss: boolean,
 *             noSandbox: boolean }} PrerenderPlan
 * @typedef {{ modulepreload: ModulepreloadPlan | null, prerender: PrerenderPlan | null }} AdvancedPlan
 * @typedef {{ key: string, message: string }} ConfigProblem
 * @typedef {{ cyan: (text: string) => string, pink: (text: string) => string }} Colors
 */

const root = 'app.build.advanced'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isStringList = (value) => Array.isArray(value) && value.every(item => typeof item === 'string')
const show = (value) => value === undefined ? 'nothing' : JSON.stringify(value)

/**
 * The file a route is written to, relative to dist.
 *
 * @param {string} route  e.g. "/", "/about", "/blog/intro/"
 * @returns {string}      e.g. "index.html", "about/index.html", "blog/intro/index.html"
 */
export const routeToOutputPath = (route) => {
  if (typeof route !== 'string' || !route.startsWith('/')) {
    throw new Error(`should start with "/", got ${show(route)}`)
  }
  if (/[?#\\]/.test(route)) {
    throw new Error(`should have no query, fragment or backslash, got ${show(route)}`)
  }
  // Not valid in Windows file names, or percent-encoded (servers look up the decoded path)
  if (/[:*"<>|%]/.test(route)) {
    throw new Error(`should have none of the characters : * " < > | %, got ${show(route)}`)
  }
  let segments = route.slice(1).replace(/\/$/, '').split('/')
  if (segments.length === 1 && segments[0] === '') return 'index.html'
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`should have no empty, "." or ".." segments, got ${show(route)}`)
  }
  // "/about.html" would become about.html/index.html, and "/index.html" collides with dist/index.html
  if (segments[segments.length - 1].toLowerCase().endsWith('.html')) {
    throw new Error(`should be a page path, not an .html file (use "/" instead of "/index.html"), got ${show(route)}`)
  }
  return [...segments, 'index.html'].join('/')
}

const isSafeRelativeHtml = (file) =>
  typeof file === 'string' &&
  file.endsWith('.html') &&
  !file.startsWith('/') &&
  !file.includes('\\') &&
  file.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')

/**
 * A relative path that stays inside the folder it is resolved from.
 *
 * @param {string} file
 * @returns {boolean}
 */
export const isInsideProject = (file) => {
  let normalized = path.posix.normalize(file.replace(/\\/g, '/'))
  return !path.posix.isAbsolute(normalized) &&
    !/^[A-Za-z]:/.test(normalized) &&
    normalized !== '..' &&
    !normalized.startsWith('../')
}

// True for anything a browser reads as an IP address, short forms included
// ("10.1", "167772161" and "0x7f.1" all parse as IPv4 hosts)
const isIpHost = (hostname) => {
  try {
    return net.isIP(new URL(`http://${hostname}`).hostname) !== 0
  } catch (_) {
    return false
  }
}

const checkUnknownKeys = (object, allowed, at, problem) =>
  Object.keys(object)
    .filter(key => !allowed.includes(key))
    .forEach(key => problem(`${at}.${key}`, `is not a known option (expected one of: ${allowed.join(', ')})`))

const readModulepreload = (mp, problem) => {
  let at = `${root}.modulepreload`
  if (!isObject(mp)) return problem(at, `should be an object, got ${show(mp)}`)
  checkUnknownKeys(mp, ['exclude'], at, problem)

  let exclude = mp.exclude === undefined ? [] : mp.exclude
  if (!isStringList(exclude)) {
    return problem(`${at}.exclude`, `should be a list of regular expressions (strings), got ${show(mp.exclude)}`)
  }
  exclude.forEach((pattern, index) => {
    try {
      new RegExp(pattern)
    } catch (_) {
      problem(`${at}.exclude[${index}]`, `is not a valid regular expression: ${show(pattern)}`)
    }
  })
  return { exclude }
}

const readRoutes = (routes, at, problem) => {
  if (!isStringList(routes) || routes.length === 0) {
    problem(`${at}.routes`, `should be a non-empty list of paths like ["/"], got ${show(routes)}`)
    return []
  }
  let outputs = []
  routes.forEach((route, index) => {
    try {
      outputs.push(routeToOutputPath(route))
    } catch (error) {
      problem(`${at}.routes[${index}]`, error.message)
    }
  })
  outputs
    .filter((output, index) => outputs.indexOf(output) !== index)
    .forEach(output => problem(`${at}.routes`, `lists the same page twice (dist/${output})`))
  return outputs
}

const readFiles = (files, at, problem) => {
  if (!isObject(files)) {
    return problem(`${at}.files`, `should map URLs to project files, like { "/config.json": "config/prod.json" }, got ${show(files)}`)
  }
  Object.entries(files).forEach(([urlPath, file]) => {
    if (!urlPath.startsWith('/')) {
      problem(`${at}.files`, `has the URL ${show(urlPath)}, which should start with "/"`)
    }
    if (typeof file !== 'string' || file === '') {
      problem(`${at}.files["${urlPath}"]`, `should be a file path relative to elm-land.json, got ${show(file)}`)
    } else if (!isInsideProject(file)) {
      problem(`${at}.files["${urlPath}"]`, `should be a file inside the project, got ${show(file)}`)
    }
  })
}

const readPrerender = (pr, problem) => {
  let at = `${root}.prerender`
  if (!isObject(pr)) return problem(at, `should be an object, got ${show(pr)}`)
  checkUnknownKeys(pr, ['routes', 'shell', 'waitFor', 'remove', 'hostname', 'files', 'criticalCss', 'noSandbox'], at, problem)

  let outputs = readRoutes(pr.routes, at, problem)

  let shell = pr.shell === undefined ? 'shell.html' : pr.shell
  if (shell !== null && !isSafeRelativeHtml(shell)) {
    problem(`${at}.shell`, `should be an .html file inside dist (like "shell.html") or null, got ${show(pr.shell)}`)
  } else if (shell !== null && outputs.includes(shell)) {
    problem(`${at}.shell`, `would overwrite a prerendered page (dist/${shell})`)
  }

  let waitFor = pr.waitFor === undefined ? null : pr.waitFor
  if (waitFor !== null && (typeof waitFor !== 'string' || waitFor.trim() === '')) {
    problem(`${at}.waitFor`, `should be a CSS selector, got ${show(pr.waitFor)}`)
  }

  let remove = pr.remove === undefined ? [] : pr.remove
  if (!isStringList(remove)) {
    problem(`${at}.remove`, `should be a list of CSS selectors, got ${show(pr.remove)}`)
  }

  // Lowercased, as browsers report it in a URL's origin
  let hostname = pr.hostname === undefined ? 'localhost' : pr.hostname
  if (typeof hostname !== 'string' || !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(hostname)) {
    problem(`${at}.hostname`, `should be a hostname like "localhost", got ${show(pr.hostname)}`)
  } else if (isIpHost(hostname) && hostname !== '127.0.0.1') {
    problem(`${at}.hostname`, `should be a name, or "127.0.0.1": Chrome can only map names to the local server, got ${show(pr.hostname)}`)
  } else {
    hostname = hostname.toLowerCase()
  }

  let noSandbox = pr.noSandbox === undefined ? false : pr.noSandbox
  if (typeof noSandbox !== 'boolean') {
    problem(`${at}.noSandbox`, `should be true or false, got ${show(pr.noSandbox)}`)
  }

  let files = pr.files === undefined ? {} : pr.files
  readFiles(files, at, problem)

  let criticalCss = pr.criticalCss === undefined ? false : pr.criticalCss
  if (typeof criticalCss !== 'boolean') {
    problem(`${at}.criticalCss`, `should be true or false, got ${show(pr.criticalCss)}`)
  }

  return { routes: pr.routes, shell, waitFor, remove, hostname, files, criticalCss, noSandbox }
}

/**
 * Checks "app.build.advanced" and fills in the defaults. A missing block
 * gives a null plan: the build stays as it is.
 *
 * @param {any} config  the whole elm-land.json
 * @returns {{ ok: true, plan: AdvancedPlan | null } | { ok: false, problems: ConfigProblem[] }}
 */
export const validateAdvancedConfig = (config) => {
  let app = isObject(config) ? config.app : undefined
  let build = isObject(app) ? app.build : undefined
  if (build === undefined || build === null) return { ok: true, plan: null }

  /** @type {ConfigProblem[]} */
  let problems = []
  let problem = (key, message) => { problems.push({ key, message }) }

  if (!isObject(build)) {
    problem('app.build', `should be an object, got ${show(build)}`)
    return { ok: false, problems }
  }
  checkUnknownKeys(build, ['advanced'], 'app.build', problem)

  let advanced = build.advanced
  if (advanced === undefined || advanced === null) {
    return problems.length ? { ok: false, problems } : { ok: true, plan: null }
  }
  if (!isObject(advanced)) {
    problem(root, `should be an object, got ${show(advanced)}`)
    return { ok: false, problems }
  }
  checkUnknownKeys(advanced, ['modulepreload', 'prerender'], root, problem)

  let has = (value) => value !== undefined && value !== null
  let plan = {
    modulepreload: has(advanced.modulepreload) ? readModulepreload(advanced.modulepreload, problem) : null,
    prerender: has(advanced.prerender) ? readPrerender(advanced.prerender, problem) : null
  }

  return problems.length ? { ok: false, problems } : { ok: true, plan }
}

/**
 * @param {ConfigProblem[]} problems
 * @param {Colors} colors
 * @returns {string}
 */
export const describeConfigProblems = (problems, { cyan, pink }) => [
  `    The ${cyan('app.build.advanced')} section of your ${cyan('elm-land.json')} has`,
  `    ${problems.length === 1 ? 'a problem' : `${problems.length} problems`}:`,
  '',
  ...problems.map(({ key, message }) => `    ${pink(key)} ${message}`),
  '',
  `    See ${cyan('https://elm.land/reference/elm-land-json')} for every option.`
].join('\n')
