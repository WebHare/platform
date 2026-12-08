/* Debug flags used by the rich text editor:
   - rte:            general logging (initialization, pasting, undo items, dirty state)
   - rte-selection:  reading, normalizing and setting the selection
   - rte-formatting: calculating the formatting state of the selection
   - rte-icc:        parsing and inserting content (insertContainerContents)
   - rte-hardenter:  handling of the enter key in the structured editor
*/

import StructuredEditor from './internal/structurededitor';
import FreeEditor from './internal/free-editor';
import "./styling";
import './richeditor.scss';
import './internal/buttons.scss';
import './internal/widgets.scss';
import type { EditorBaseOptions } from './internal/editorbase';

export { preloadCSS } from "./internal/styleloader";
export { getTargetInfo } from "./internal/support";

export function createRTE(parentnode: HTMLElement, options: Partial<EditorBaseOptions>) {
  if (!options.structure)
    return new FreeEditor(parentnode, options);
  else
    return new StructuredEditor(parentnode, options);
}
