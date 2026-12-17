// Failures of the advanced build, and the text the terminal shows for them.
//
//   Value     AdvancedBuildError.detail
//               { kind: 'missing-peer', name }
//             | { kind: 'prerender', route }
//             | { kind: 'step', step }
//   Promote   describeMissingPeer, describeAdvancedBuildError   (pure)

export class AdvancedBuildError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: 'missing-peer', name: string } | { kind: 'prerender', route: string } | { kind: 'step', step: string }} detail
   */
  constructor(message, detail) {
    super(message)
    this.detail = detail
  }
}

const peerPurpose = {
  puppeteer: `"prerender" opens your app in headless Chrome`,
  beasties: `"criticalCss" inlines the CSS your prerendered pages use`
}

/**
 * @param {string} name  "puppeteer" or "beasties"
 * @param {import('./config.js').Colors} colors
 * @returns {string}
 */
export const describeMissingPeer = (name, { cyan, pink }) => [
  `    The ${pink('app.build.advanced')} option ${peerPurpose[name] || 'you enabled'},`,
  `    which needs the ${cyan(name)} package. It isn't installed in this project.`,
  '',
  `    To fix this, run this command next to your ${cyan('elm-land.json')}:`,
  '',
  `        npm install --save-dev ${name}`
].join('\n')

/**
 * @param {{ message: string, detail?: AdvancedBuildError['detail'] }} error
 * @param {import('./config.js').Colors} colors
 * @returns {string}
 */
export const describeAdvancedBuildError = ({ message, detail }, colors) => {
  if (detail && detail.kind === 'missing-peer') return describeMissingPeer(detail.name, colors)
  let where = detail && detail.kind === 'prerender'
    ? `prerendering the ${colors.pink(`"${detail.route}"`)} route`
    : `the ${colors.pink((detail && detail.step) || 'advanced')} step`
  return [
    `    Something went wrong in ${where}:`,
    '',
    ...String(message).split('\n').map(line => '    ' + line)
  ].join('\n')
}
