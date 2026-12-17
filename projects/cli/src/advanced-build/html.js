// HTML transforms on the built shell, and the chunk list they hint (pure).
//
//   Value     BundleChunk   { fileName, isEntry, imports, dynamicImports }
//             (the "chunk" items of the RollupOutput vite.build returns)
//   Promote   preloadChunks, addModulepreloadHints, injectBody

/**
 * @typedef {{ fileName: string, isEntry: boolean, imports: string[], dynamicImports: string[] }} BundleChunk
 */

/**
 * The chunks that get a modulepreload hint: every chunk the entries import,
 * statically or with import(), transitively. Entries are left out. An excluded
 * chunk is not hinted, and neither is what only it imports.
 *
 * Paths are dist-relative file names from the bundle, e.g. "assets/lazy-1a2b.js".
 *
 * @param {BundleChunk[]} chunks
 * @param {string[]} exclude  regular expressions, tested against the file's base name
 * @returns {string[]}
 */
export const preloadChunks = (chunks, exclude) => {
  let patterns = exclude.map(pattern => new RegExp(pattern))
  let byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  let isExcluded = (fileName) => {
    let baseName = fileName.split('/').pop()
    return patterns.some(pattern => pattern.test(baseName))
  }

  let seen = new Set()
  let queue = chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.fileName)
  let entries = new Set(queue)
  while (queue.length > 0) {
    let fileName = queue.shift()
    if (seen.has(fileName)) continue
    seen.add(fileName)
    let chunk = byName.get(fileName)
    if (!chunk) continue
    for (let next of [...chunk.imports, ...chunk.dynamicImports]) {
      if (!seen.has(next) && byName.has(next) && !isExcluded(next)) queue.push(next)
    }
  }
  return [...seen].filter(fileName => !entries.has(fileName) && byName.has(fileName)).sort()
}

/**
 * Adds a modulepreload link before </head> for each href not already there.
 *
 * @param {string} html
 * @param {string[]} hrefs
 * @returns {{ html: string, added: string[] }}
 */
export const addModulepreloadHints = (html, hrefs) => {
  if (!html.includes('</head>')) throw new Error('the HTML has no </head>')
  let added = hrefs.filter((href, index) =>
    hrefs.indexOf(href) === index && !html.includes(`href="${href}"`))
  if (added.length === 0) return { html, added }
  let links = added.map(href => `  <link rel="modulepreload" crossorigin href="${href}">\n  `).join('')
  return { html: html.replace('</head>', () => links + '</head>'), added }
}

const emptyBody = /<body([^>]*)>\s*<\/body>/

/**
 * Puts captured markup into the shell's empty <body>.
 *
 * @param {string} shell
 * @param {string} body
 * @returns {string}
 */
export const injectBody = (shell, body) => {
  if (!emptyBody.test(shell)) throw new Error('the HTML shell has no empty <body>')
  return shell.replace(emptyBody, (_, attributes) => `<body${attributes}>${body}</body>`)
}
