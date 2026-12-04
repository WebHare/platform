/// @ts-nocheck -- Bulk rename to enable TypeScript validation

import EditorBase, { type EditorBaseOptions } from './editorbase';
import type Range from './dom/range';

export default class FreeEditor extends EditorBase {
  constructor(element: HTMLElement, options: Partial<EditorBaseOptions>) {
    options = { ...options, allowundo: false }; //free editor doesnt really support undo
    super(element, options);
    this._constructorTail();
  }

  addListLevel() {
    this.execCommand('indent');
    this.stateHasChanged();
  }

  removeListLevel() {
    this.execCommand('outdent');
    this.stateHasChanged();
  }

  // Toggle bulleted list for the selection
  _toggleBulletedList() {
    this.execCommand('insertunorderedlist');
    this.stateHasChanged();
  }

  // Toggle numbered list for the selection
  _toggleNumberedList() {
    this.execCommand('insertorderedlist');
    this.stateHasChanged();
  }

  //ADDME: Use our own function instead of having the browser make something up
  _setAlignment(align: string) {
    let cmd = '';
    switch (align) {
      case 'center':
        cmd = 'justifycenter';
        break;
      case 'right':
        cmd = 'justifyright';
        break;
      case 'justified':
        cmd = 'justifyfull';
        break;
      default: // 'left'
        cmd = 'justifyleft';
        break;
    }
    this.execCommand(cmd);
    this.stateHasChanged();
  }

  getAvailableListActions(range: Range) {
    const insidelist = range.getAncestorClosest("ul,ol", this.getBody());
    const havelist = range.querySelectorAll("ul,ol,li").length;

    return {
      canincrease: Boolean(insidelist || havelist),
      candecrease: Boolean(insidelist || havelist)
    };
  }

  _pasteContent(pastecontent: HTMLDivElement) {
    throw new Error(`Only supported by the StructuredEditor`); // easier for CI tests to have this function existing
  }
}
