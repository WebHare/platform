import type { BlockStyle } from "./parsedstructure";
import type { ActionState } from "./types";

/// A text style (eg bold or a hyperlink), named by its (normalized) node name. Can also hold preserved attributes
export type TextStyleRecord = { nodeName: string } & Record<string, string>;

export class TextFormattingState {
  hyperlink = false;
  bulletedlist = false;
  numberedlist = false;
  alignleft = false;
  aligncenter = false;
  alignright = false;
  alignjustified = false;
  haveselection = false;
  isblockwidget = false;
  isinlinewidget = false;

  textstyles: TextStyleRecord[] = [];
  propstarget: HTMLElement | null = null;

  actionstate: ActionState = {};
  actionparent: HTMLElement | null = null; // nearest ol/ul/td/th

  tables: HTMLTableElement[] = [];
  tablestyle: BlockStyle | null = null;
  blockstyle: BlockStyle | null = null;

  cellparent: HTMLTableCellElement | null = null;

  /// Set by the structured editor: the text styles that all blocks in the selection allow
  limited?: { textstyles: string[] };

  hasTextStyle(nodeName: string) {
    return this.getTextStyleByNodeName(nodeName) !== null;
  }

  getTextStyleByNodeName(nodeName: string) {
    for (let i = 0; i < this.textstyles.length; ++i)
      if (this.textstyles[i].nodeName === nodeName)
        return this.textstyles[i];
    return null;
  }
}
