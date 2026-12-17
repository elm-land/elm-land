import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { trifecta } from './trifecta.js'
import { routeToOutputPath, validateAdvancedConfig } from '../../src/advanced-build/config.js'
import { findEntryChunk, selectPreloadChunks, addModulepreloadHints, injectBody } from '../../src/advanced-build/html.js'
import { planRequest } from '../../src/advanced-build/server.js'
import { hostResolverArgs, shouldContinueRequest } from '../../src/advanced-build/capture.js'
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
    'not-a-string': [42]
  },
  property: {
    arbitrary: fc.array(segment, { minLength: 1, maxLength: 4 }).map(parts => ['/' + parts.join('/'), parts]),
    holds: ([route, parts], output) =>
      output === parts.join('/') + '/index.html' && routeToOutputPath(route + '/') === output
  },
  mutants: {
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
    'build-not-object': [withBuild(true)]
  },
  property: {
    arbitrary: fc.tuple(fc.constantFrom('routes', 'waitFor', 'criticalCss', 'remove', 'hostname', 'files', 'shell'), fc.oneof(fc.integer(), fc.constant([1])))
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
    'ignores-unknown-keys': (config) => {
      let result = validateAdvancedConfig(config)
      if (result.ok) return result
      let problems = result.problems.filter(problem => !problem.message.startsWith('is not a known option'))
      return problems.length ? { ok: false, problems } : { ok: true, plan: { modulepreload: null, prerender: null } }
    }
  }
})

// ---- Promote: findEntryChunk ------------------------------------------------

trifecta({
  name: 'findEntryChunk',
  subject: findEntryChunk,
  cases: {
    'vite-output': ['<head><script type="module" crossorigin src="/assets/index-AB12.js"></script></head>'],
    'classic-script-first': ['<script src="/assets/legacy.js"></script><script type="module" src="/assets/index-X.js"></script>'],
    'external-module': ['<script type="module" src="https://cdn.example/x.js"></script>'],
    'none': ['<head></head><body></body>']
  },
  property: {
    arbitrary: segment.map(name => [`<script type="module" crossorigin src="/assets/${name}-h4sh.js"></script>`, name + '-h4sh.js']),
    holds: ([, file], output) => output === file
  },
  mutants: {
    'any-script': (html) => { let m = /src="\/assets\/([^"]+)"/.exec(html); return m ? m[1] : null },
    'never-finds': () => null
  }
})

// ---- Promote: selectPreloadChunks --------------------------------------------

trifecta({
  name: 'selectPreloadChunks',
  subject: selectPreloadChunks,
  cases: {
    'typical': [['index-a.js', 'lazy-b.js', 'admin-c.js', 'style-d.css'], 'index-a.js', ['^admin-']],
    'no-exclude': [['index-a.js', 'b.js', 'a.js'], 'index-a.js', []],
    'no-entry': [['x.js'], null, []],
    'two-patterns': [['a-1.js', 'b-1.js', 'c-1.js'], null, ['^a-', '^c-']]
  },
  property: {
    arbitrary: fc.uniqueArray(segment, { maxLength: 8 }).map(names => names.map(n => n + '.js')).map(files => [files, files[0] || null, []]),
    holds: ([files, entry], output) =>
      output.every(file => files.includes(file) && file !== entry) &&
      output.length === Math.max(0, files.length - 1)
  },
  mutants: {
    'keeps-entry': (files, _entry, exclude) => selectPreloadChunks(files, null, exclude),
    'ignores-exclude': (files, entry) => selectPreloadChunks(files, entry, []),
    'keeps-css': (files, entry, exclude) =>
      files.filter(f => f !== entry && !exclude.some(p => new RegExp(p).test(f))).sort()
  },
  sentinels: ['keeps-entry']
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
const options = { files: { '/config/app.json': 'config/prod.json' }, isDistFile: (f) => distFiles.includes(f) }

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
    'dotted-route': ['/v1.2']
  },
  property: {
    arbitrary: fc.tuple(fc.array(segment, { minLength: 1, maxLength: 3 }), fc.boolean())
      .map(([parts, withExtension]) => ['/r/' + parts.join('/') + (withExtension ? '.js' : ''), withExtension ? 'not-found' : 'shell']),
    holds: ([, expected], output) => output.kind === expected
  },
  mutants: {
    'shell-for-everything': () => ({ kind: 'shell' }),
    'no-extras': (pathname) => planRequest(pathname, { ...options, files: {} }),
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

test('describeAdvancedBuildError names the install command and the failing route', () => {
  let plain = { cyan: (t) => t, pink: (t) => t }
  assert.match(describeAdvancedBuildError({ message: '', detail: { kind: 'missing-peer', name: 'puppeteer' } }, plain), /npm install --save-dev puppeteer/)
  assert.match(describeAdvancedBuildError({ message: 'boom', detail: { kind: 'prerender', route: '/about' } }, plain), /"\/about" route:\n\n    boom/)
})
