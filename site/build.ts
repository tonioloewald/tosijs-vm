/**
 *   bun run site          builds the doc site into .site/ and exits
 *   bun run site --serve  and then serves it, rebuilding as its sources change
 */
import { buildSite, devServer } from 'tosijs-ui/site'
import config from './config'

const build = async () => {
  if (!(await buildSite(config))) throw new Error('site build failed')
}

try {
  await build()
} catch (e) {
  console.error(e)
  process.exit(1)
}
if (!process.argv.includes('--serve')) process.exit(0)
await devServer(config, { build })
