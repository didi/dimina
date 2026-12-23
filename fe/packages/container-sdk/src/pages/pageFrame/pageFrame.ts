import { modDefine, modRequire } from '@dimina/common'
// Vite bundles these side effects. Keep the published declaration independent of the workspace.
/** @internal */
import './pageFrame.scss'
/** @internal */
import '@dimina/components/style'
/** @internal */
import './vconsole'
/** @internal */
import '@dimina/render'

window.modDefine = modDefine
window.modRequire = modRequire
