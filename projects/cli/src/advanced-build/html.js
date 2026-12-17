// HTML transforms on the built shell (pure).
//
//   Promote   findEntryChunk, selectPreloadChunks, addModulepreloadHints, injectBody

/**
 * The file name of the entry chunk Vite put in the shell.
 *
 * @param {string} html
 * @returns {string | null}  e.g. "index-5NzVIir7.js"
 */
export const findEntryChunk = (html) => {
  for (let match of html.matchAll(/<script\b[^>]*>/g)) {
    let tag = match[0]
    if (!/\btype="module"/.test(tag)) continue
    let src = /\bsrc="\/assets\/([^"/]+\.js)"/.exec(tag)
    if (src) return src[1]
  }
  return null
}

/**
 * The chunks that get a modulepreload hint: every .js file except the entry
 * and the ones an exclude pattern matches.
 *
 * @param {string[]} files    file names in dist/assets
 * @param {string | null} entry
 * @param {string[]} exclude  regular expressions, tested against the file name
 * @returns {string[]}
 */
export const selectPreloadChunks = (files, entry, exclude) => {
  let patterns = exclude.map(pattern => new RegExp(pattern))
  return files
    .filter(file => file.endsWith('.js') && file !== entry)
    .filter(file => !patterns.some(pattern => pattern.test(file)))
    .sort()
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
