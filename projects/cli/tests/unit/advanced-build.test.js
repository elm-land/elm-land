import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { trifecta } from './trifecta.js'
import { routeToOutputPath, validateAdvancedConfig, isInsideProject } from '../../src/advanced-build/config.js'
import { preloadChunks, addModulepreloadHints, injectBody } from '../../src/advanced-build/html.js'
import { bundleChunks } from '../../src/advanced-build/index.js'
import { planRequest } from '../../src/advanced-build/server.js'
import { hostResolverArgs, shouldContinueRequest, describeLaunchFailure } from '../../src/advanced-build/capture.js'
import { describeAdvancedBuildError } from '../../src/advanced-build/errors.js'

const segment = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,8}$/)

// ---- Promote: routeToOutputPath ---------------------------------------------

trifecta({
  name: 'routeToOutputPath',
  subject: routeToOutputPath,
  cases: {
    'root': ['/'],
    'one-segment': ['/about'],
    'trailing-slash': ['/about/'],
    'nested': ['/blog/intro'],
    'no-leading-slash': ['about'],
    'dot-dot': ['/../etc'],
    'empty-segment': ['/a//b'],
    'query': ['/search?q=1'],
    'dotted': ['/docs/v1.2'],
    'index-html': ['/index.html'],
    'html-file': ['/blog/post.HTML'],
    'windows-illegal': ['/a:b'],
    'percent-encoded': ['/caf%C3%A9'],
    'not-a-string': [42]
  },
  property: {
    arbitrary: fc.array(segment, { minLength: 1, maxLength: 4 }).map(parts => ['/' + parts.join('/'), parts]),
    holds: ([route, parts], output) =>
      output === parts.join('/') + '/index.html' && routeToOutputPath(route + '/') === output
  },
  mutants: {
    'allows-html-routes': (route) => {
      try {
        return routeToOutputPath(route)
      } catch (error) {
        if (!/\.html/.test(error.message)) throw error
        return route.slice(1) + '/index.html'
      }
    },
    'flat-file': (route) => route === '/' ? 'index.html' : route.slice(1).replace(/\/$/, '') + '.html',
    'keeps-dot-dot': (route) => route === '/' ? 'index.html' : route.slice(1).replace(/\/$/, '') + '/index.html',
    'root-in-folder': (route) => route.slice(1).replace(/\/$/, '') + '/index.html'
  }
})

// ---- Promote: validateAdvancedConfig ----------------------------------------

const withBuild = (build) => ({ app: { html: {}, build } })

trifecta({
  name: 'validateAdvancedConfig',
  subject: validateAdvancedConfig,
  cases: {
    'no-build': [{ app: {} }],
    'no-advanced': [withBuild({})],
    'null-advanced': [withBuild({ advanced: null })],
    'modulepreload-only': [withBuild({ advanced: { modulepreload: {} } })],
    'modulepreload-exclude': [withBuild({ advanced: { modulepreload: { exclude: ['^admin-'] } } })],
    'bad-regex': [withBuild({ advanced: { modulepreload: { exclude: ['('] } } })],
    'prerender-defaults': [withBuild({ advanced: { prerender: { routes: ['/'] } } })],
    'prerender-full': [withBuild({
      advanced: {
        prerender: {
          routes: ['/', '/about'],
          shell: '200.html',
          waitFor: 'main',
          remove: ['.later'],
          hostname: 'prerender.invalid',
          files: { '/config.json': 'config/prod.json' },
          criticalCss: true
        }
      }
    })],
    'shell-null': [withBuild({ advanced: { prerender: { routes: ['/'], shell: null } } })],
    'wrong-types': [withBuild({ advanced: { prerender: { routes: '/', waitFor: 3, criticalCss: 'yes', remove: '.x' } } })],
    'unknown-key': [withBuild({ advanced: { prerendr: {} } })],
    'shell-outside-dist': [withBuild({ advanced: { prerender: { routes: ['/'], shell: '../shell.html' } } })],
    'shell-overwrites-route': [withBuild({ advanced: { prerender: { routes: ['/'], shell: 'index.html' } } })],
    'duplicate-routes': [withBuild({ advanced: { prerender: { routes: ['/a', '/a/'] } } })],
    'bad-hostname': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: 'http://x' } } })],
    'bad-files': [withBuild({ advanced: { prerender: { routes: ['/'], files: { 'config.json': 3 } } } })],
    'build-not-object': [withBuild(true)],
    'uppercase-hostname': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: 'Prerender.Example' } } })],
    'ip-hostname': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: '10.0.0.1' } } })],
    'short-ipv4': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: '10.1' } } })],
    'integer-ipv4': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: '167772161' } } })],
    'hex-ipv4': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: '0x7f.1' } } })],
    'name-with-digits': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: 'web1.prerender.invalid' } } })],
    'loopback-ip': [withBuild({ advanced: { prerender: { routes: ['/'], hostname: '127.0.0.1' } } })],
    'files-outside-project': [withBuild({ advanced: { prerender: { routes: ['/'], files: { '/a.json': '../../secret.json', '/b.json': '/etc/passwd' } } } })],
    'no-sandbox': [withBuild({ advanced: { prerender: { routes: ['/'], noSandbox: true } } })],
    'no-sandbox-wrong-type': [withBuild({ advanced: { prerender: { routes: ['/'], noSandbox: 'yes' } } })]
  },
  property: {
    arbitrary: fc.tuple(fc.constantFrom('routes', 'waitFor', 'criticalCss', 'remove', 'hostname', 'files', 'shell', 'noSandbox'), fc.oneof(fc.integer(), fc.constant([1])))
      .map(([key, value]) => [withBuild({ advanced: { prerender: { routes: ['/'], [key]: value } } }), key]),
    holds: ([, key], result) => {
      return result.ok === false &&
        result.problems.some(problem => problem.key.startsWith(`app.build.advanced.prerender.${key}`))
    }
  },
  mutants: {
    'always-off': () => ({ ok: true, plan: null }),
    'no-defaults': (config) => {
      let result = validateAdvancedConfig(config)
      if (!result.ok || !result.plan || !result.plan.prerender) return result
      return { ...result, plan: { ...result.plan, prerender: { ...result.plan.prerender, shell: null, hostname: undefined } } }
    },
    'keeps-hostname-case': (config) => {
      let result = validateAdvancedConfig(config)
      let hostname = config && config.app && config.app.build && config.app.build.advanced &&
        config.app.build.advanced.prerender && config.app.build.advanced.prerender.hostname
      return result.ok && result.plan.prerender && typeof hostname === 'string'
        ? { ...result, plan: { ...result.plan, prerender: { ...result.plan.prerender, hostname } } }
        : result
    },
    'dotted-quad-check-only': (config) => {
      let result = validateAdvancedConfig(config)
      let pr = config && config.app && config.app.build && config.app.build.advanced && config.app.build.advanced.prerender
      let hostname = pr && pr.hostname
      if (result.ok || typeof hostname !== 'string' || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return result
      let problems = result.problems.filter(problem => !problem.key.endsWith('.hostname'))
      return problems.length ? { ok: false, problems } : validateAdvancedConfig({ ...config, app: { ...config.app, build: { advanced: { ...config.app.build.advanced, prerender: { ...pr, hostname: 'localhost' } } } } })
    },
    'ignores-unknown-keys': (config) => {
      let result = validateAdvancedConfig(config)
      if (result.ok) return result
      let problems = result.problems.filter(problem => !problem.message.startsWith('is not a known option'))
      return problems.length ? { ok: false, problems } : { ok: true, plan: { modulepreload: null, prerender: null } }
    }
  }
})

// ---- Promote: preloadChunks -----------------------------------------------------

const chunk = (fileName, imports = [], dynamicImports = [], isEntry = false) => ({ fileName, isEntry, imports, dynamicImports })

trifecta({
  name: 'preloadChunks',
  subject: preloadChunks,
  cases: {
    'typical': [[
      chunk('assets/index-a.js', ['assets/shared-s.js'], ['assets/lazy-b.js', 'assets/admin-c.js'], true),
      chunk('assets/shared-s.js'),
      chunk('assets/lazy-b.js', ['assets/shared-s.js'], ['assets/deep-d.js']),
      chunk('assets/deep-d.js'),
      chunk('assets/admin-c.js', ['assets/admin-only-e.js']),
      chunk('assets/admin-only-e.js')
    ], ['^admin-']],
    'no-imports': [[chunk('assets/index-a.js', [], [], true)], []],
    'unreachable-chunk': [[chunk('assets/index-a.js', [], [], true), chunk('assets/orphan-z.js')], []],
    'cycle': [[
      chunk('assets/index-a.js', [], ['assets/x.js'], true),
      chunk('assets/x.js', ['assets/y.js']),
      chunk('assets/y.js', ['assets/x.js'])
    ], []],
    'unknown-import': [[chunk('assets/index-a.js', ['assets/missing.js'], [], true)], []],
    'no-entry': [[chunk('assets/x.js')], []]
  },
  property: {
    arbitrary: fc.uniqueArray(segment, { minLength: 1, maxLength: 8 }).map(names => {
      let files = names.map(n => 'assets/' + n + '.js')
      let chunks = files.map((f, i) => chunk(f, [], files.slice(i + 1, i + 2), i === 0))
      return [chunks, []]
    }),
    holds: ([chunks], output) =>
      output.length === chunks.length - 1 && !output.includes(chunks[0].fileName)
  },
  mutants: {
    'every-chunk': (chunks, exclude) =>
      chunks.filter(c => !c.isEntry && !exclude.some(p => new RegExp(p).test(c.fileName.split('/').pop()))).map(c => c.fileName).sort(),
    'static-only': (chunks, exclude) => preloadChunks(chunks.map(c => ({ ...c, dynamicImports: [] })), exclude),
    'not-transitive': (chunks, exclude) => {
      let entries = chunks.filter(c => c.isEntry)
      let names = new Set(chunks.map(c => c.fileName))
      return [...new Set(entries.flatMap(e => [...e.imports, ...e.dynamicImports]))]
        .filter(f => names.has(f) && !exclude.some(p => new RegExp(p).test(f.split('/').pop()))).sort()
    },
    'keeps-entry': (chunks, exclude) => preloadChunks(chunks, exclude).concat(chunks.filter(c => c.isEntry).map(c => c.fileName)).sort(),
    'ignores-exclude': (chunks) => preloadChunks(chunks, [])
  },
  sentinels: ['keeps-entry', 'not-transitive']
})

test('bundleChunks keeps only the JS chunks of a Vite build output', () => {
  let output = { output: [
    { type: 'chunk', fileName: 'assets/index-a.js', isEntry: true, imports: [], dynamicImports: ['assets/b.js'] },
    { type: 'asset', fileName: 'assets/style.css' },
    { type: 'chunk', fileName: 'assets/b.js', isEntry: false }
  ] }
  assert.deepEqual(bundleChunks([output]), bundleChunks(output))
  assert.deepEqual(bundleChunks(output), [
    { fileName: 'assets/index-a.js', isEntry: true, imports: [], dynamicImports: ['assets/b.js'] },
    { fileName: 'assets/b.js', isEntry: false, imports: [], dynamicImports: [] }
  ])
})

test('isInsideProject refuses paths that leave the project', () => {
  assert.equal(isInsideProject('config/prod.json'), true)
  assert.equal(isInsideProject('./a/../b.json'), true)
  assert.equal(isInsideProject('../x.json'), false)
  assert.equal(isInsideProject('a/../../x.json'), false)
  assert.equal(isInsideProject('/etc/passwd'), false)
  assert.equal(isInsideProject('C:\\x.json'), false)
})

// ---- Promote: addModulepreloadHints / injectBody ------------------------------

const shell = '<!DOCTYPE html>\n<html>\n<head>\n  <script type="module" src="/assets/index-a.js"></script>\n  </head>\n<body>\n</body>\n</html>'

trifecta({
  name: 'addModulepreloadHints',
  subject: addModulepreloadHints,
  cases: {
    'two-hints': [shell, ['/assets/a.js', '/assets/b.js']],
    'none': [shell, []],
    'duplicate': [shell, ['/assets/a.js', '/assets/a.js']],
    'already-there': [shell.replace('</head>', '<link rel="modulepreload" href="/assets/a.js"></head>'), ['/assets/a.js']],
    'dollar-in-href': [shell, ['/assets/$&.js']],
    'no-head': ['<body></body>', ['/assets/a.js']]
  },
  property: {
    arbitrary: fc.array(segment, { minLength: 1, maxLength: 5 }).map(names => [shell, [...names, names[0]].map(n => `/assets/${n}.js`)]),
    holds: ([, hrefs], output) =>
      hrefs.every(href => output.html.split(`href="${href}"`).length === 2) &&
      output.added.length === new Set(hrefs).size
  },
  mutants: {
    'not-idempotent': (html, hrefs) => {
      let links = hrefs.map(h => `<link rel="modulepreload" href="${h}">`).join('')
      return { html: html.replace('</head>', links + '</head>'), added: hrefs }
    },
    'replacement-pattern': (html, hrefs) => {
      if (!html.includes('</head>')) throw new Error('the HTML has no </head>')
      let added = hrefs.filter((h, i) => hrefs.indexOf(h) === i && !html.includes(`href="${h}"`))
      let links = added.map(h => `  <link rel="modulepreload" crossorigin href="${h}">\n  `).join('')
      return { html: html.replace('</head>', links + '</head>'), added }
    }
  },
  sentinels: ['not-idempotent']
})

test('injectBody fills the empty body and keeps its attributes', () => {
  assert.equal(injectBody('<body class="x">\n</body>', '<p>hi $&</p>'), '<body class="x"><p>hi $&</p></body>')
  assert.throws(() => injectBody('<body><p>already</p></body>', ''), /no empty <body>/)
})

// ---- Promote: planRequest -----------------------------------------------------

const distFiles = ['index.html', 'assets/index-a.js', 'style.css']
const options = { files: { '/config/app.json': 'config/prod.json' }, routes: ['/docs/v1.2'], isDistFile: (f) => distFiles.includes(f) }

trifecta({
  name: 'planRequest',
  subject: (pathname) => planRequest(pathname, options),
  cases: {
    'extra-file': ['/config/app.json'],
    'asset': ['/assets/index-a.js'],
    'route': ['/about'],
    'nested-route': ['/blog/intro/'],
    'root': ['/'],
    'missing-asset': ['/assets/gone.js'],
    'traversal': ['/../package.json'],
    'dotted-path': ['/v1.2'],
    'dotted-route-in-routes': ['/docs/v1.2'],
    'dotted-route-in-routes-trailing-slash': ['/docs/v1.2/']
  },
  property: {
    arbitrary: fc.tuple(fc.array(segment, { minLength: 1, maxLength: 3 }), fc.boolean())
      .map(([parts, withExtension]) => ['/r/' + parts.join('/') + (withExtension ? '.js' : ''), withExtension ? 'not-found' : 'shell']),
    holds: ([, expected], output) => output.kind === expected
  },
  mutants: {
    'shell-for-everything': () => ({ kind: 'shell' }),
    'no-extras': (pathname) => planRequest(pathname, { ...options, files: {} }),
    'ignores-routes': (pathname) => planRequest(pathname, { ...options, routes: [] }),
    'allows-traversal': (pathname) =>
      pathname.includes('..') ? { kind: 'dist', file: pathname.slice(1) } : planRequest(pathname, options)
  },
  sentinels: ['shell-for-everything']
})

// ---- Promote: capture helpers -------------------------------------------------

test('hostResolverArgs maps only non-local names', () => {
  assert.deepEqual(hostResolverArgs('localhost'), [])
  assert.deepEqual(hostResolverArgs('127.0.0.1'), [])
  assert.deepEqual(hostResolverArgs('prerender.invalid'), ['--host-resolver-rules=MAP prerender.invalid 127.0.0.1'])
})

test('shouldContinueRequest lets through same-origin code and data only', () => {
  let origin = 'http://localhost:4000'
  assert.equal(shouldContinueRequest({ url: origin + '/assets/a.js', resourceType: 'script' }, origin), true)
  assert.equal(shouldContinueRequest({ url: origin + '/config.json', resourceType: 'fetch' }, origin), true)
  assert.equal(shouldContinueRequest({ url: origin + '/a.webp', resourceType: 'image' }, origin), false)
  assert.equal(shouldContinueRequest({ url: origin + '/f.woff2', resourceType: 'font' }, origin), false)
  assert.equal(shouldContinueRequest({ url: origin + '/v.mp4', resourceType: 'media' }, origin), false)
  assert.equal(shouldContinueRequest({ url: 'https://cdn.example/x.js', resourceType: 'script' }, origin), false)
  assert.equal(shouldContinueRequest({ url: 'not a url', resourceType: 'script' }, origin), false)
})

test('describeLaunchFailure points to noSandbox only for sandbox errors', () => {
  let sandbox = 'Failed to launch the browser process! No usable sandbox!'
  assert.match(describeLaunchFailure(sandbox, false), /"noSandbox": true/)
  assert.equal(describeLaunchFailure(sandbox, true), sandbox)
  assert.equal(describeLaunchFailure('Could not find Chrome (ver. 140)', false), 'Could not find Chrome (ver. 140)')
})

test('describeAdvancedBuildError names the install command and the failing route', () => {
  let plain = { cyan: (t) => t, pink: (t) => t }
  assert.match(describeAdvancedBuildError({ message: '', detail: { kind: 'missing-peer', name: 'puppeteer' } }, plain), /npm install --save-dev puppeteer/)
  assert.match(describeAdvancedBuildError({ message: 'boom', detail: { kind: 'prerender', route: '/about' } }, plain), /"\/about" route:\n\n    boom/)
})
