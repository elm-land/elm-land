// Opens routes in headless Chrome (puppeteer) and captures the <body> markup.
//
//   Promote   hostResolverArgs, shouldContinueRequest, describeLaunchFailure   (pure)
//   Collect   captureRoutes                              (IO)

import { AdvancedBuildError } from './errors.js'

const localHostnames = ['localhost', '127.0.0.1']

/**
 * Chrome flags that send a non-local hostname to the local server.
 *
 * @param {string} hostname
 * @returns {string[]}
 */
export const hostResolverArgs = (hostname) =>
  localHostnames.includes(hostname) ? [] : [`--host-resolver-rules=MAP ${hostname} 127.0.0.1`]

const blockedResourceTypes = ['image', 'media', 'font']

/**
 * During capture only same-origin requests for code, styles and data go through.
 *
 * @param {{ url: string, resourceType: string }} request
 * @param {string} origin  e.g. "http://localhost:4321"
 * @returns {boolean}
 */
export const shouldContinueRequest = ({ url, resourceType }, origin) => {
  if (blockedResourceTypes.includes(resourceType)) return false
  try {
    return new URL(url).origin === origin
  } catch (_) {
    return false
  }
}

/**
 * The launch error, with a pointer to "noSandbox" when Chrome's sandbox is what failed.
 *
 * @param {string} message
 * @param {boolean} noSandbox
 * @returns {string}
 */
export const describeLaunchFailure = (message, noSandbox) => {
  let text = String(message || 'Chrome did not start')
  return !noSandbox && /sandbox/i.test(text)
    ? `${text}\n\nChrome's sandbox cannot start here (common in Docker, as root, and on\nUbuntu 23.10+). Set "noSandbox": true under app.build.advanced.prerender.`
    : text
}

const timeoutMs = 60_000

const captureOne = async ({ browser, origin, route, prerender }) => {
  let page = await browser.newPage()
  let errors = []
  page.on('pageerror', (error) => errors.push(error && error.message ? error.message : String(error)))
  await page.setRequestInterception(true)
  page.on('request', (request) =>
    shouldContinueRequest({ url: request.url(), resourceType: request.resourceType() }, origin)
      ? request.continue()
      : request.abort())

  try {
    let response = await page.goto(origin + route, { waitUntil: 'networkidle0', timeout: timeoutMs })
    if (!response || !response.ok()) {
      throw new Error(`the page answered HTTP ${response ? response.status() : 'nothing'}`)
    }
    if (prerender.waitFor) {
      await page.waitForSelector(prerender.waitFor, { timeout: timeoutMs })
    }
    if (errors.length > 0) {
      throw new Error(`the page threw an error: ${errors.join('; ')}`)
    }
    return await page.evaluate((selectors) => {
      let body = document.body.cloneNode(true)
      selectors.forEach(selector => body.querySelectorAll(selector).forEach(node => node.remove()))
      return body.innerHTML
    }, prerender.remove)
  } catch (error) {
    throw new AdvancedBuildError(error && error.message ? error.message : String(error), { kind: 'prerender', route })
  } finally {
    await page.close().catch(() => { })
  }
}

/**
 * @param {{ puppeteer: any, prerender: import('./config.js').PrerenderPlan, port: number }} options
 * @returns {Promise<Record<string, string>>}  route -> body innerHTML
 */
export const captureRoutes = async ({ puppeteer, prerender, port }) => {
  let origin = new URL(`http://${prerender.hostname}:${port}`).origin
  let browser
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: [
        ...(prerender.noSandbox ? ['--no-sandbox'] : []),
        ...hostResolverArgs(prerender.hostname)
      ]
    })
  } catch (error) {
    throw new AdvancedBuildError(describeLaunchFailure(error && error.message, prerender.noSandbox), { kind: 'step', step: 'starting Chrome' })
  }
  let bodies = {}
  try {
    for (let route of prerender.routes) {
      bodies[route] = await captureOne({ browser, origin, route, prerender })
    }
  } finally {
    // A close failure must not hide the capture's own error
    await browser.close().catch(() => { })
  }
  return bodies
}
