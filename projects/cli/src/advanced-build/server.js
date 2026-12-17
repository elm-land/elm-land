// The local server the prerender captures from: dist, the extra "files", and
// the SPA shell for extension-less paths.
//
//   Promote   planRequest, contentTypeFor   (pure)
//   Collect   serveDist                     (IO)

import fs from 'fs/promises'
import fsSync from 'fs'
import http from 'http'
import path from 'path'

/**
 * How the local server answers a path.
 *
 * @param {string} pathname   the decoded URL path, e.g. "/assets/index.js"
 * @param {{ files: Record<string, string>, routes?: string[], isDistFile: (relative: string) => boolean }} options
 * @returns {{ kind: 'extra', file: string } | { kind: 'dist', file: string } | { kind: 'shell' } | { kind: 'not-found' }}
 */
export const planRequest = (pathname, { files, routes = [], isDistFile }) => {
  if (Object.prototype.hasOwnProperty.call(files, pathname)) {
    return { kind: 'extra', file: files[pathname] }
  }
  // A configured route is a page even when it looks like a file ("/docs/v1.2")
  let withoutSlash = (p) => p.length > 1 ? p.replace(/\/$/, '') : p
  if (routes.some(route => withoutSlash(route) === withoutSlash(pathname))) {
    return { kind: 'shell' }
  }
  let segments = pathname.split('/').filter(segment => segment !== '')
  if (segments.some(segment => segment === '..' || segment.includes('\\'))) {
    return { kind: 'not-found' }
  }
  let relative = segments.join('/')
  if (relative !== '' && isDistFile(relative)) return { kind: 'dist', file: relative }
  let last = segments[segments.length - 1] || ''
  return path.posix.extname(last) ? { kind: 'not-found' } : { kind: 'shell' }
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm'
}

/**
 * @param {string} file
 * @returns {string}
 */
export const contentTypeFor = (file) =>
  contentTypes[path.extname(file).toLowerCase()] || 'application/octet-stream'

const isFile = (file) => {
  try {
    return fsSync.statSync(file).isFile()
  } catch (_) {
    return false
  }
}

/**
 * Serves dist on 127.0.0.1, on a free port.
 *
 * @param {{ distDir: string, projectDir: string, shell: string, files: Record<string, string>, routes: string[] }} options
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export const serveDist = async ({ distDir, projectDir, shell, files, routes }) => {
  let server = http.createServer(async (req, res) => {
    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname)
    } catch (_) {
      res.writeHead(400)
      return res.end()
    }
    let answer = planRequest(pathname, {
      files,
      routes,
      isDistFile: (relative) => isFile(path.join(distDir, relative))
    })
    try {
      if (answer.kind === 'extra' || answer.kind === 'dist') {
        let file = answer.kind === 'extra'
          ? path.resolve(projectDir, answer.file)
          : path.join(distDir, answer.file)
        let content = await fs.readFile(file)
        res.writeHead(200, { 'content-type': contentTypeFor(file) })
        return res.end(content)
      }
      if (answer.kind === 'shell') {
        res.writeHead(200, { 'content-type': contentTypes['.html'] })
        return res.end(shell)
      }
    } catch (_) {
      // An unreadable file is a 404, like a missing one
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: server.address().port,
    close: () => new Promise(resolve => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  }
}
