/**
 * The doc site, https://vm.tosijs.net, built by tosijs-ui/site. The README is the home page.
 * `docs/` is a SOURCE here, and ships in the package: the site is written to `.site/`.
 */
import { readFileSync } from 'node:fs'
import { defineSiteConfig } from 'tosijs-ui/site'

const GITHUB = 'https://github.com/tonioloewald/tosijs-vm'

export default defineSiteConfig({
  name: 'tosijs-vm',
  description:
    "Runs a program you didn't write: metered, confined to what you hand it, with its inputs and result checked.",
  baseUrl: 'https://vm.tosijs.net',
  host: 'github-pages',
  port: 8793,
  outputDir: '.site',
  docsJson: 'site/docs.json',
  staticDirs: ['site/static'],
  // in the header's own colour: the icon's green is the header's background
  logo: readFileSync(
    new URL('./static/favicon.svg', import.meta.url),
    'utf8'
  ).replaceAll('#1f7a6d', 'currentColor'),
  theme: { accent: '#1f7a6d' },
  projectLinks: { tosijs: 'https://tosijs.net', github: GITHUB },
  navbarLinks: [
    { href: 'https://tosijs.net', label: 'tosijs', icon: 'tosi' },
    { href: GITHUB, label: 'github', icon: 'github' },
  ],
  docPaths: ['README.md', 'site/pages', 'docs', 'CHANGELOG.md'],
  sectionsDir: 'site/pages',
  bundleEntry: './site/entry.ts',
  // most of our code is a host's, and is not meant to run in a page: ```js:inline does
  liveExamples: 'opt-in',
  exampleView: 'code',
  checkExamples: { contextKeys: ['tosijs-vm/ast', 'tjs-lang/lang'] },
  emitLibrary: false,
  strict: true,
})
