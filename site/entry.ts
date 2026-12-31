/**
 * The bundle every page of the doc site loads. A live example's imports resolve to what is set
 * here: this repo's own source.
 */
import 'tosijs-ui'
// a bundle of our own replaces tosijs-ui's, and its root import leaves the doc system out
import 'tosijs-ui/doc-browser'
import 'tosijs-ui/live-example'
import * as ast from '../src/vm/ast'
import * as all from '../src/index'

for (const el of Array.from(document.querySelectorAll('tosi-doc-system'))) {
  ;(el as any).context = { 'tosijs-vm/ast': ast, 'tosijs-vm': all }
}
