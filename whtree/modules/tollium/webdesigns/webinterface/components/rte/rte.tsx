import * as dompack from 'dompack';
import ComponentBase from '@mod-tollium/webdesigns/webinterface/components/base/compbase';

import { Counter } from "@mod-tollium/web/ui/components/basecontrols/counter";
import { getUTF8Length } from "@webhare/std";

import * as $todd from "@mod-tollium/web/ui/js/support";
import * as rteapi from '@mod-tollium/web/ui/components/richeditor';

import { getTid } from "@webhare/gettid";
import type { EditorBaseOptions, UpdateTargetSettings } from '@mod-tollium/web/ui/components/richeditor/internal/editorbase';
import type { ComponentStandardAttributes, ToddCompBase } from '@mod-tollium/web/ui/js/componentbase';
import type { Borders } from '../base/tools';
import type { ExternalStructureDef } from '@mod-tollium/web/ui/components/richeditor/internal/parsedstructure';
import type { PreloadedCSS } from '@mod-tollium/web/ui/components/richeditor/internal/styleloader';
import type { SelectionMatch } from '@mod-tollium/web/ui/js/types';
import type { ActionState, GetPlainTextMethod, GetPlainTextOptions, RTEContextMenuEvent, RTEWidget, TargetInfo } from '@mod-tollium/web/ui/components/richeditor/internal/types';
import type StructuredEditor from '@mod-tollium/web/ui/components/richeditor/internal/structurededitor';
import { SingleFileUploader, type UploadInstructions } from '@webhare/upload';

// eslint-disable-next-line @typescript-eslint/no-require-imports
require("@mod-tollium/web/ui/components/richeditor/richeditor.lang.json"); //TODO use our own language section.

interface ValueMessage {
  value: string;
}
interface RTEAttributes extends ComponentStandardAttributes, ValueMessage {
  readonly: boolean | undefined;
  allowtags: string[];
  margins: string | undefined;
  preloadedcss: PreloadedCSS | null | undefined;
  cssinstance: string | null | undefined;
  htmlclass: string | undefined;
  bodyclass: string | undefined;
  csscode: string | undefined;
  required: boolean;
  allowinspect: boolean;
  borders: Borders;
  showcounter: boolean;
  countmethod: string;
  toplaintextmethod: GetPlainTextMethod;
  toplaintextmethodoptions: GetPlainTextOptions;
  warnlength: number;
  allownewembeddedobjects: boolean;
  allowvideo: boolean;
  structure: ExternalStructureDef | null;
}

export default class ObjRTE extends ComponentBase {
  callbacks = new Map<string, (result: unknown) => void>;
  rteoptions: Partial<EditorBaseOptions>;

  rte: ReturnType<typeof rteapi.createRTE>;
  declare node: HTMLElement; //declare that it will always be set

  // actions = [];
  borders: Borders;
  hint = '';
  required = false;
  valueid = '';

  /// Selection for enabled actions ()
  _selectionflags: Array<Record<string, boolean>> = [{}];
  /// The RTE value after any restructuring (eg after setValue), used to detect actual changes
  restructuredcontent = '';

  _showcounter = false;
  _countmethod = "";
  _toplaintextmethod: GetPlainTextMethod;
  _toplaintextmethodoptions: RTEAttributes["toplaintextmethodoptions"] = [];
  _textwarnlength = 0;

  _counter?: Counter;

  _pendingactiontargetseq = 0;
  _pendingactiontargets: Array<{
    id: number;
    target: TargetInfo;
  }> = [];

  allowinspect: boolean;
  _warnlength: number;

  constructor(parentcomp: ToddCompBase | null, data: RTEAttributes) {
    super(parentcomp, data);
    this.componenttype = "rte";

    this.hint = data.hint || '';
    this.required = data.required;
    this.borders = data.borders;
    this._showcounter = data.showcounter;
    this._countmethod = data.countmethod;
    this._toplaintextmethod = data.toplaintextmethod;
    this._toplaintextmethodoptions = data.toplaintextmethodoptions;
    this._warnlength = data.warnlength;
    this.allowinspect = data.allowinspect;

    const hidebuttons = [];
    if (!data.allownewembeddedobjects)
      hidebuttons.push('object-insert');
    if (!data.allowvideo)
      hidebuttons.push('object-video');
    if (!data.structure || !data.structure.blockstyles.some(function (style) { return style.type === "table"; }))
      hidebuttons.push('table');

    this.rteoptions =
    {
      enabled: data.enabled,
      readonly: data.readonly,

      language: 'en',//parent.app.lang      // FIXME
      allowtags: data.allowtags.length ? data.allowtags : null,
      structure: data.structure,
      margins: data.margins,
      preloadedcss: data.preloadedcss,
      cssinstance: data.cssinstance,
      hidebuttons: hidebuttons,
      htmlclass: data.htmlclass,
      bodyclass: data.bodyclass,
      csscode: data.csscode,
      propertiesaction: true,
      onRenderEmbeddedObjects: instancerefs => this.renderEmbeddedObjects(instancerefs),
      onUploadImage: !data.structure || data.structure.blockstyles.some(style => "textstyles" in style && style.textstyles.includes("img")) ? (image, fileName) => this.uploadImage(image, fileName) : undefined
    };

    if (!this.rteoptions.structure) {
      //ADDME standard styling should be class-selectable and implemented by designfiels rte css itself or a theme
      this.rteoptions.csscode = '.' + data.cssinstance + '.wh-rtd-editor-htmlnode { font: 0.7em Tahoma,"Lucida Grande","DejaVu Sans",freesans,arial,helvetica,sans-serif; }\n'
        + '.' + data.cssinstance + ' blockquote { border: #666666 solid 0; border-left-width: 2px; margin: 5px 0; padding: 0 5px; color: #555555; }\n'
        + '.' + data.cssinstance + ' blockquote blockquote { color: #666666; }\n'
        + '.' + data.cssinstance + ' blockquote blockquote blockquote { color: #777777; }\n'
        + '.' + data.cssinstance + ' p { padding:0; margin: 0}\n';
    }

    // Build our DOM (buildNode)
    this.node = <div data-name={this.name} propTodd={this} />;
    this.rte = rteapi.createRTE(this.node, this.rteoptions);
    if (this.rteoptions.structure)
      this.node.classList.add("structured");

    this.rte.onStateChange(() => this._onRTEStateChange());

    if (this._showcounter) {
      this._counter = new Counter({ count: 0, limit: this._warnlength, focusnode: this.node });
      this.node.appendChild(this._counter.node);
    }

    ["Top", "Right", "Bottom", "Left"].forEach(bordername => {
      // 1px is the default from designfiles css

      //@ts-expect-error this needs a bit of cleanup
      if (this.borders && !this.borders[bordername.toLowerCase()])
        //@ts-expect-error this needs a bit of cleanup
        this.node.style[`border${bordername}Width`] = "0px";
    });

    this.node.propTodd = this;
    this.node.addEventListener("wh:richeditor-action", evt => this._doExecuteAction(evt));
    this.node.addEventListener("wh:richeditor-change", evt => this._gotChange());
    this.node.addEventListener("wh:richeditor-contextmenu", evt => this._gotContextMenu(evt));

    this.setValue(data);
  }

  destroy() {
    this.rte.destroy();
    super.destroy();
  }

  static asyncTransformMessage(message: { cssurl?: string; preloadedcss?: PreloadedCSS }) {
    if (message.cssurl) {
      const preload = rteapi.preloadCSS([message.cssurl]);
      message.preloadedcss = preload;
      return preload.loadpromise;
    }
    return null;
  }

  /****************************************************************************************************************************
  * Property getters & setters
  */

  setValue(newvalue: ValueMessage) {
    this.rte.setValue(newvalue.value);
    this.restructuredcontent = this.rte.getValue();
  }

  getSubmitValue() {
    //If the server retrieves our value, we should also save the current restruturedvalue so we will properly start triggering Dirty again
    this.restructuredcontent = this.rte.getValue();
    return this.restructuredcontent;
  }


  /****************************************************************************************************************************
  * Dimensions
  */

  calculateDimWidth() {
    this.width.min = 200;
  }

  calculateDimHeight() {
    this.height.min = 120;
  }

  relayout() {
    this.debugLog("dimensions", "relayouting set width=" + this.width.set + ", set height=" + this.height.set);
    this.node.style.width = this.width.set + 'px';
    this.node.style.height = this.height.set + 'px';
  }


  /****************************************************************************************************************************
  * Component state
  */

  isEnabledOn(checkflags: string[], min: number, max: number, selectionmatch: SelectionMatch) {
    return $todd.checkEnabledFlags(this._selectionflags, checkflags, min, max, selectionmatch);
  }


  /****************************************************************************************************************************
  * Events
  */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _doExecuteAction(event: any) {
    const action = event.detail.action;
    let messagetag = '';
    if (event.detail.callback) {
      messagetag = 'cb' + ++this._pendingactiontargetseq;
      this.callbacks.set(messagetag, event.detail.callback);
    }

    if (["a-href", "object-insert", "object-video"].includes(action)) {
      event.stopPropagation();
      event.preventDefault();
      this.doButtonClick(action, messagetag);
    }
    if (["action-properties", "webhare-inspect"].includes(action)) {
      //FIXME RTE should always send us getTargetInfo reslt...
      const affectednodeinfo = event.detail.actiontargetinfo || rteapi.getTargetInfo(event.detail.actiontarget);

      if (affectednodeinfo) { //new properties API may not require any rework from us at all, except from not transmitting the node itself over JSON
        //preserve the actiontarget - the RTE will need it when the response comes in
        const actionid = ++this._pendingactiontargetseq;
        this._pendingactiontargets.push({ id: actionid, target: affectednodeinfo });

        //removing the __node makes the rest of the data JSON-safe
        this.queueMessage('properties2', { actionid, affectednodeinfo: { ...affectednodeinfo, __node: null }, action, subaction: event.detail.subaction }, true);
        event.preventDefault();
        return;
      }
    }
  }

  /** Have our server side component render pasted embedded objects */
  private async renderEmbeddedObjects(instancerefs: string[]): Promise<RTEWidget[]> {
    const result = await this.asyncRequest<{ widgets: RTEWidget[] }>("renderEmbeddedObjects", { instancerefs }, { modal: false });
    return result.widgets;
  }

  /** Upload an image added to the RTE through our server side component */
  private async uploadImage(image: Blob, fileName: string): Promise<string> {
    const uploader = new SingleFileUploader(image);
    const instructions = await this.asyncRequest<UploadInstructions>("requestImageUpload", { manifest: uploader.manifest }, { modal: false });
    const uploaded = await uploader.upload(instructions);
    //'filename', not 'fileName': asyncRequest would send that as 'file_name'
    const result = await this.asyncRequest<{ url: string }>("getUploadedImageURL", { token: uploaded.token, filename: fileName }, { modal: false });
    return result.url;
  }

  doButtonClick(button: string, messagetag: string) {
    this.queueMessage('buttonclick', { button, messagetag }, true);
  }

  _onRTEStateChange() {
    const selstate = this.rte ? this.rte.getSelectionState() : null;
    const actionstate: ActionState = selstate ? selstate.actionstate : {};

    const row = this._selectionflags[0];
    Object.keys(actionstate).forEach(key => {
      const available = actionstate[key]?.available || false;
      if (row[key] !== available) {
        row[key] = available;
      }
    });

    if (this._showcounter)
      this._updateCounter();
  }

  _updateCounter() {
    if (!this._counter)
      return;

    let count = 0;

    const text = this.rte.getPlainText(this._toplaintextmethod, this._toplaintextmethodoptions);
    if (this._countmethod === "plaintext:characters")
      count = text.length;
    else if (this._countmethod === "plaintext:bytes")
      count = getUTF8Length(text);

    this._counter.update({ count: count });
  }

  _gotContextMenu(event: RTEContextMenuEvent) {
    if (this.allowinspect && event.detail.actiontarget && event.detail.actiontarget.type === 'embeddedobject')
      event.detail.menuitems.push({ action: "webhare-inspect", title: getTid("tollium:components.rte.inspect") });
  }

  onMsgUpdateProps2(data: { actionid: number; settings: UpdateTargetSettings | null }) {
    const actiontargetidx = this._pendingactiontargets.findIndex(pendingtarget => pendingtarget.id === data.actionid);
    if (actiontargetidx === -1) {
      console.log("Received update for unknown actiontarget #" + data.actionid, data);
      return;
    }

    const actiontarget = this._pendingactiontargets[actiontargetidx].target;
    this._pendingactiontargets.splice(actiontargetidx, 1);

    if (!data.settings) //it's just a cancellation
      return;

    this.rte.updateTarget(actiontarget, data.settings);
  }

  onMsgUpdateValue(data: ValueMessage) {
    this.setValue(data);
  }

  _gotChange() {
    if (this.pendingValueSubmit)
      return; //we are already dirty

    //Figure out if we *actually* changed
    if (this.restructuredcontent !== this.rte.getValue())
      this.setDirty();
  }

  private resolveCallback(messagetag: string, result: object | null) {
    const cb = this.callbacks.get(messagetag);
    if (!cb)
      throw new Error(`Callback for message ${messagetag} not found`);
    this.callbacks.delete(messagetag);
    cb(result);
  }

  /** This callback is invoked by rte.whlib if an action associated with a tagged message was cancelled (ie cancelling insert widget) */
  onMsgCancel(data: { messagetag: string }) {
    this.resolveCallback(data.messagetag, null);
  }

  onMsgInsertHyperlink(data: { url: string; target: string }) {
    this.rte.getEditor().insertHyperlink(data.url, { target: data.target });
  }

  onMsgInsertEmbeddedObject(data: { messagetag?: string; widget: RTEWidget }) {
    if (data.messagetag) {
      this.resolveCallback(data.messagetag, data.widget);
      return;
    }

    (this.rte.getEditor() as StructuredEditor).insertEmbeddedObject(data.widget);
  }

  onMsgInsertImage(data: { link: string; width: number; height: number }) {
    this.rte.getEditor().insertImage(data.link, data.width, data.height);
  }

  onMsgUpdateEnabled(data: { value: boolean }) {
    this.rte.setEnabled(data.value);
  }

  onMsgUpdateClasses(data: { htmlclass: string; bodyclass: string }) {
    this.rte.setHTMLClass(data.htmlclass);
    this.rte.setBodyClass(data.bodyclass);
  }
}
