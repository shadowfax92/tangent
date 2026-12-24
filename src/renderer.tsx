/** Mount the sidebar even if no document can be opened. Boards owns the canvas lifetime. */
import { createRoot } from 'react-dom/client'
import { startAppearance } from './appearance'
import { Boards } from './canvas/Boards'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@xyflow/react/dist/base.css'
import './canvas/theme.css'
import './canvas/window.css'
import './canvas/attachments.css'
import './canvas/path.css'
import './canvas/navigation.css'
import './canvas/card-width.css'
import './canvas/runs.css'

const root = createRoot(document.getElementById('root') as HTMLElement)
void startAppearance().then(() => root.render(<Boards />))
