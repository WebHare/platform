# Rich text editor internals

This document describes how the rich text editor (RTE) that edits rich text documents (RTDs) is built. It is meant for
people changing the editor itself. The code lives in `whtree/modules/tollium/web/ui/components/richeditor/`
(`mod::tollium/web/ui/components/richeditor/`).

## Where the editor is used

The editor is a plain browser component without a dependency on the Tollium application framework, so it can be
tested on a simple page and reused outside the backend. It has three users:

- Tollium's `<richdocument>` component: `mod::tollium/webdesigns/webinterface/components/rte/rte.tsx`.
- The RTD field of Publisher forms: `mod::publisher/js/forms/fields/rtd/index.ts`.
- The test page at `/.webhare_testsuite/tests/pages/rte/` (`mod::webhare_testsuite/web/tests/pages/rte/`).

All of them create the editor with `createRTE(node, options)` from `index.ts`, which returns a `StructuredEditor`
when `options.structure` is set and a `FreeEditor` otherwise.

## Edit modes

- **Structured**: enforces a structure on the generated HTML. Every piece of content lives in a block (paragraph,
  heading, list, table) with a block style from the structure definition, and only the text styles that block style
  allows. This is what almost every RTD in WebHare uses. Undo, tables, embedded objects (widgets) and paste cleanup
  only exist in this mode.
- **Free**: unstructured editing that supports as many tags as possible and leaves most of the work to the browser
  through `document.execCommand`. `options.allowtags` limits the available formatting.

## Files

| File | Contents |
| --- | --- |
| `index.ts` | Public entry point: `createRTE`, `preloadCSS`, `getTargetInfo`. Imports the styling. |
| `styling.ts` | Only the CSS, for pages that need the editor's styling without its code. |
| `internal/rtecompbase.ts` | `RTECompBase`: applies option defaults and builds the DOM skeleton. |
| `internal/editorbase.tsx` | `EditorBase`: selection, undo stack, events, actions, images, drag and drop. |
| `internal/undo.ts` | `EditorUndoItem` and `UndoLock`: recording and replaying the changes of one undo step. |
| `internal/formattingstate.ts` | `TextFormattingState`: the formatting and available actions at the selection. |
| `internal/clearformatting.ts` | Serializes content without its formatting, for the 'clear formatting' action. |
| `internal/free-editor.ts` | `FreeEditor`. |
| `internal/structurededitor.tsx` | `StructuredEditor`: inserting content, block styles, lists, enter and delete handling. |
| `internal/structured/parser.ts` | `ContentParser`: parses a DOM tree into the `ParsedItem` tree that the structured editor inserts. |
| `internal/structured/lists.ts` | Finds the list items a 'change list level' action applies to. |
| `internal/parsedstructure.ts` | `ParsedStructure`: the structure definition (block, table and cell styles) in a usable form. |
| `internal/domlevel.ts` | `Locator`, `Range` and all DOM manipulation primitives. |
| `internal/dom/rangeiterator.ts` | An iterator over the nodes in a range (only used by tests). |
| `internal/selection.ts` | `SelectionInterface`: reads and sets the browser selection inside one node. |
| `internal/tableeditor.tsx` | `TableEditor`: resizing, inserting, deleting, merging and splitting of rows and columns. |
| `internal/toolbar.tsx` | `RTEToolbar` and its buttons. |
| `internal/support.ts` | Embedded object nodes, `getCleanValue`, `getTargetInfo`. |
| `internal/clipboard.ts` | Copies the selection to the clipboard. |
| `internal/pastecleanup.ts` | `PasteCleanup`: first cleanup pass on pasted HTML. |
| `internal/styleloader.ts` | Shares the stylesheets of RTD types between the editors on a page. |
| `internal/markerfont.ts` | Puts the font that shows non-breaking spaces and soft hyphens in front of the editor's fonts. |
| `internal/rtd-markers.ttx`, `.woff2` | That font: its source and the compiled font. |
| `internal/snapshots.ts` | Compact snapshots of a DOM tree with a selection, used by the tests. |
| `internal/richdebug.ts` | Debugging helpers: the debug logging of the editors, the test page and the tests. |
| `internal/utils.ts` | Limits and helpers for pasted images, and the placeholder shown while an image is uploaded. |

The class hierarchy is `RTECompBase` → `EditorBase` (abstract) → `FreeEditor` / `StructuredEditor`.

## DOM structure

The editor doesn't use an iframe. It edits a `contenteditable` div in the page itself, and two divs play the roles
the `<html>` and `<body>` of an iframe used to have:

```
container                          .wh-rtd__editor (.wh-rtd--structured)
├─ toolbarnode                     .wh-rtd-toolbar
├─ stylescopenode                  .wh-rtd__stylescope + options.cssinstance
│  └─ htmldiv                      .wh-rtd__html + options.htmlclass
│     └─ bodydiv                   .wh-rtd__body + options.bodyclass   (contenteditable, getBody())
└─ undonode                        .wh-rtd__undoholder                 (hidden, contenteditable, see Undo)
```

The style scope node is where the CSS of the RTD type applies. Tollium's server side (`mod::tollium/lib/components/rte.whlib`)
generates a unique `cssinstance` class per component and rewrites the CSS to be scoped to it, so several editors
with different RTD types can share a page. The style scope node must be the
direct parent of the `wh-rtd__html` node. `styleloader.ts` reference-counts the stylesheets (`options.csslinks`,
`options.csscode`) so each one is in the page only once and is removed when the last editor using it is destroyed.
`preloadCSS` loads the stylesheets before the editor exists.

The editor assumes that the page resets default margins and paddings, and that the standard rich content styling
(`@mod-publisher/js/richcontent/styling.css`, eg. the definitions for floated images) is loaded. Sites that show RTD
content need that same styling.

## Locators and ranges

`domlevel.ts` is the foundation of the editor. Its two classes are used everywhere:

- A `Locator` is a position in the DOM: an `element` and an `offset`. For an element the offset is an index in its
  child nodes, for a text node an index in its text. The offset may be equal to the number of children or characters,
  which points past the end.
- A `Range` is a `start` and `end` locator. It is our own class, not the DOM's `Range`.

A locator's scan functions (`scanForward`, `scanBackward`) describe what is next to it in terms of what a user sees:
a character, whitespace, a `<br>`, a block boundary. Many positions in the DOM are visually the same cursor position
(`<p>a|<b>b</b></p>` and `<p>a<b>|b</b></p>`), so ranges are normalized before they're used.

### Preserved locators

The manipulation functions (`splitDom`, `combineNodes`, `moveSimpleRangeTo`, `removeSimpleRange`, `wrapRange`, ...)
take a `preservelocators` list of locators and ranges. When a function changes the DOM, it corrects every locator in
that list so it still points at the same content afterwards. An operation that makes several changes has to pass
every locator it still needs to each call. A locator that isn't passed can silently end up pointing somewhere else, which
is the most common source of bugs in this code.

### Filler `<br>`s

An empty block has no height and can't hold the cursor, so empty blocks get a `<br>` as filler ('bogus' break), and
a `<br>` at the end of a block needs a second one to be visible. `requireVisibleContentInBlockAfterLocator` adds the
fillers that are needed and `cleanupBogusBreaks` removes the ones that aren't.

## Selection

`EditorBase` keeps its own copy of the selection in `currentrange`. `getSelectionRange()` returns it and
`selectRange()` sets both the copy and the browser's selection, through `SelectionInterface`.

The editor doesn't listen to the browser's `selectionchange` event to keep the copy up to date. Instead the key and
mouse handlers call `_gotSelectionChange`, directly and again after a 1 ms timeout, to read the selection the browser
ended up with. `selectingrange` is set while the editor sets the selection itself, so those handlers ignore the
changes it causes. Firefox gets two extra calls: one before a key is handled, and a `checkDomStructure` when a node
is removed from the body (`DOMNodeRemoved`), eg. by 'select all' and 'delete' from the browser's context menu.

Selections are constrained to stay inside one table cell or, when they span cells, to whole cells
(`_constrainRangeCrossTDSelections`).

After the selection or the content changes, `stateHasChanged()` recalculates the `TextFormattingState` (the block
style, text styles, the table and cell, and which actions are available) with `getFormattingStateForRange`, updates
the table editors, fires `wh:richeditor-statechange` (which updates the toolbar) and checks whether the editor became
dirty. It doesn't compare the new state with the previous one, so the event also fires when nothing changed.

## Undo

Undo is only available in the structured editor (`options.allowundo`). The editor makes its changes with scripts, which
the browser's own undo doesn't record, but we do want the browser's undo and redo commands, keys and menu items to
work. This is how:

1. Every change to the document must be made while holding an undo lock (`UndoLock` in `undo.ts`), acquired with
   `using undolock = this.getUndoLock()`. The outermost lock creates an `EditorUndoItem`, nested locks join it.
   `using` releases the lock on every code path, including when an exception is thrown: an undo item that is never
   finished would absorb all later changes. Releasing a lock also closes any later locks on the same item that are
   still open (eg. from an overlapping asynchronous paste).
2. While it is open, the undo item records every DOM mutation in the body with a `MutationObserver`, plus the
   selection before and after.
3. When the last lock is released the item is finished. The editor then uses `execCommand("InsertHTML")` to write the
   new position in the undo stack into the hidden, contenteditable undo node. That gives the browser something it can
   undo.
4. When the user undoes or redoes, the browser changes the number in the undo node. A `MutationObserver` on that node
   calls `changeUndoPosition`, which replays the recorded mutations backwards or forwards (`undoMutationEvents`) and
   restores the selection. The mutations needed for a redo are recorded during the first undo of an item.

`setValue` resets the undo stack.

## The structured editor

### Structure definition

`options.structure` holds the block styles, cell styles and default block style of the RTD type. `ParsedStructure`
resolves the references between them. A block style has a tag (its class name), a container tag (`p`, `h1`..`h6`,
`ul`, `ol`, `table`), the text styles allowed in it and the block style that follows it on enter. Table styles also
list the block styles allowed inside the table and whether widgets are allowed.

### Parse and insert

All content that enters the document goes through the same two steps, in `insertContainerContents`:

1. `ContentParser.parseContainerContents` (`structured/parser.ts`) reads a DOM tree into a tree of `ParsedItem`s:
   blocks, lists, list items, tables, text, images, breaks and embedded objects. This is where content is forced
   into the structure: unknown elements are dropped, text styles that aren't allowed are removed, and blocks get a
   known block style (using `importfrom` to map the classes of external content).
2. `_insertParsed` builds the DOM for those items at a locator, splitting the blocks around it where needed.

This is used by `setContentsHTML`, by pasting and dropping, when changing the block style of existing content
(`changeRangeBlockStyle`) and by `refilterContent`, which reparses the whole document after a value is set.

`checkDomStructure` repairs the document after an edit: it adds missing fillers, gives a block that lost its style
the default block style, wraps loose content at the start of the document in a block and combines adjacent nodes
that can be merged.

### Keys

`EditorBase` translates key events to actions in `_handleKeyCommand`. The structured editor handles enter
(`_executeHardEnterOnRange`), shift+enter (`executeSoftEnter`) and delete and backspace (`_executeDeleteByKey`)
itself where the browser would break the structure, eg. at block boundaries and around embedded objects. Plain
typing is left to the browser. Ctrl+Shift+Space types a non-breaking space (`insertNonBreakingSpace`).

### Pasting and dropping

`gotPaste` always cancels the browser's own paste and inserts the content itself (`pasteDataTransfer`):

- Embedded objects in the pasted HTML are replaced by placeholders that only keep the instance reference
  (`replaceEmbeddedObjectsWithPlaceholders`), as the previews on the clipboard can't be trusted. The server renders
  them again through `options.onRenderEmbeddedObjects`. Without that callback they are removed.
- Images are downloaded by the browser and uploaded to the server, so the server never has to fetch arbitrary URLs.
  Images that can't be downloaded are removed.
- `PasteCleanup` removes empty blocks and repairs loose list items, and then the content is inserted with the parse
  and insert steps above.

Dropped content is inserted like a paste. A drag that starts and ends in the same editor moves the content
(`_moveDraggedContent`).

### Embedded objects

An embedded object (widget) is a `div.wh-rtd-embeddedobject` (block) or `span.wh-rtd-embeddedobject` (inline) with
the instance reference in `data-instanceref`. In the editor it has `contenteditable="false"` and contains a preview
rendered by the server plus navigation, edit and delete buttons (`buildEmbeddedObjectNode`). None of that is part of
the value: `getCleanValue` empties the node again.

### Tables

Each editable table gets a `TableEditor`, created and kept up to date by `updateTableEditors`. It adds the resize
handles and a `<colgroup>`, and implements the row, column, merge and split actions. `tableeditor.tsx` also
removes its helper nodes from the value (`cleanupTree`).

## Show formatting

The 'show formatting' action (`setShowFormatting`) sets the class `wh-rtd-formatting` on the body. The CSS then shows
the class of each block in the margin, and `markerfont.ts` makes non-breaking spaces (U+00A0) and soft hyphens (U+00AD)
visible. Nothing changes in the content: both are done with styling only. The layout can change a little: a marker
isn't exactly as wide as the space of the text's font, and a shown soft hyphen takes up room.

The markers come from the font `wh-rtd-markers`, which only has glyphs for those two characters. It has to be the
first font in the `font-family` of every element, and CSS can't prepend a font to the fonts an element already has.
So `markerfont.ts` reads all stylesheets of the page when the formatting is shown, and copies every rule that sets a
`font-family` into its own stylesheet, with the marker font prepended. The selector of each copy is limited to editors
that show their formatting with a `:where()`, which keeps its specificity the same. As that stylesheet is an adopted
stylesheet, which comes after the other stylesheets, a copy overrules its original, and the copies overrule each other
like their originals do.

Most RTD styles set their fonts with a `font` shorthand that uses `var()`, eg. `font: var(--rtd-text-font)`. The browser
doesn't know the `font-family` of such a rule, only that of the elements it applies to, and a style may declare the
variable again for some elements (eg. `--rtd-text-font: var(--rtd-table-font)` for tables). So `markerfont.ts` copies
such a rule with a variable of its own, eg. `font-family: wh-rtd-markers, var(--wh-rtd-fontfamily-rtd-text-font)`, and
copies every declaration of `--rtd-text-font` as a declaration of `--wh-rtd-fontfamily-rtd-text-font` with only its
`font-family`, with the same selector. That variable then has the right `font-family` on every element. A `var()` in
the place of the `font-family` (eg. `font: 16px var(--rtd-text-fontfamily)`) is copied as it is, and other `var()`s
(eg. for the size) are replaced by their values in the editor whose formatting is shown.

Fonts that are set in a way that can't be copied get no markers: by a stylesheet from another origin (which can't be
read), by a `style` attribute, or inside an anonymous `@layer`.

The font is built from `rtd-markers.ttx` with [fontTools](https://github.com/fonttools/fonttools):
`ttx --flavor woff2 -o rtd-markers.woff2 rtd-markers.ttx`. What the browsers need from it:

- The glyphs get their own colour from the `COLR`/`CPAL` tables, to tell a non-breaking space from a degree sign.
- Chromium only draws a soft hyphen if the font replaces its glyph, which the `ccmp` feature in `GSUB` does. Firefox
  and Safari never draw a soft hyphen in the middle of a line, whatever the font has.
- Safari uses the width of the font's space glyph for a non-breaking space, so the font has a space too. The
  `unicode-range` of the `@font-face` rule keeps it from being used for real spaces.

## Value and dirty state

`setValue` puts the HTML in the body and runs `reprocessAfterExternalSet`, which in the structured editor reparses
it. `getValue` returns `getCleanValue(body)`: a copy of the body without embedded object previews, table editor
nodes and tabindex attributes.

The value right after `setValue` is kept as the original value. A change makes the editor dirty and fires
`wh:richeditor-dirty`. `clearDirty` makes the current value the original.

## Actions and events

Toolbar buttons, keys and context menu items all end up in `executeAction(action, actiontarget)`. Actions the editor
can't finish by itself, such as picking a hyperlink or the properties of an image, table or widget, are dispatched as a
cancellable `wh:richeditor-action` event. The integration handles it, usually with a dialog, and reports back with
`updateTarget(actiontarget, settings)` or one of the insert functions. `getTargetInfo` turns the target of such an
action into JSON-safe data that can be sent to the server.

Events fired by the editor:

| Event | Fired |
| --- | --- |
| `wh:richeditor-action` | An action needs the integration (see above). |
| `wh:richeditor-statechange` | The formatting state or selection may have changed. |
| `wh:richeditor-change` | Any mutation in the body, except during `setValue`. |
| `wh:richeditor-dirty` | The editor became dirty. |
| `wh:richeditor-contextmenu` | A context menu is requested. The listener can change `detail.menuitems`. |

## Debugging

- All debug logging is enabled with debug flags, which are declared in `mod::platform/moduledefinition.xml`. `rte` is the
  general flag (initialization, pasting, undo items, dirty state). The noisier parts have their own flag, always
  named `rte-<part>`:
  - `rte-selection`: reading, normalizing and setting the selection.
  - `rte-formatting`: calculating the formatting state of the selection.
  - `rte-icc`: parsing and inserting content (`insertContainerContents`).
  - `rte-hardenter`: handling of the enter key in the structured editor.
- `richdebug.getStructuredOuterHTML(node, locators)` prints a tree with the locators marked in it. The tests use the
  same notation: text nodes are quoted and `(*0*)`, `(*1*)` mark locator positions, eg.
  `<p class="normal">"a(*0*)b(*1*)"</p>`.
- F2 in the editor logs information about the cursor position.
- The test page (`/.webhare_testsuite/tests/pages/rte/?editor=structured` or `?editor=free`) shows the source of the
  document next to the editor, with the selection marked.

## Tests

The tests are tagged `rte`: `wh runtest --tag=rte all`.

- `mod::webhare_testsuite/tests/wh/jscomponents/rte/` tests the editor on the test page: `testdomlevel.ts` for the
  DOM primitives, `teststructured*.ts` for the structured editor and `testtableedit-*.ts` for tables.
- `mod::webhare_testsuite/tests/tollium/richdoc/` tests the editor inside Tollium.
- `mod::tollium/js/testframework-rte.tsx` has the helpers: `setStructuredContent` and `testEqSelHTMLEx` set and
  compare content with a selection in the notation above, and `runWithUndo` runs an action and checks that undo and redo
  restore the states before and after it.

## Known issues

- The integrations reach through `getEditor()` to call the editor directly (eg. `insertHyperlink`,
  `insertEmbeddedObject`). `RTEComponent` in `internal/types.ts` is the interface they should be limited to.
- `EditorBase` imports the forms service to upload images. The integration should provide that, as it does for
  rendering embedded objects.
- Images can't be resized inside the editor, only through their properties.
- There is no 'email' mode that breaks out of a quoted block (`<blockquote>`) on enter. Tollium's email editors use
  the free editor as it is.
- The Firefox-only `DOMNodeRemoved` listener uses a deprecated mutation event. It should be replaced, eg. by the
  `MutationObserver` that already watches the body for changes.
