/**
 * The bundle every page of the doc site loads. A live example's imports resolve to what is set
 * here: this repo's own source for the VM, and tjs-lang's compiler, as the README has it for now.
 */
import 'tosijs-ui'
// a bundle of our own replaces tosijs-ui's, and its root import leaves the doc system out
import 'tosijs-ui/doc-browser'
import 'tosijs-ui/live-example'
import * as ast from '../src/vm/ast'
import * as lang from 'tjs-lang/lang'

for (const el of Array.from(document.querySelectorAll('tosi-doc-system'))) {
  ;(el as any).context = { 'tosijs-vm/ast': ast, 'tjs-lang/lang': lang }
}
