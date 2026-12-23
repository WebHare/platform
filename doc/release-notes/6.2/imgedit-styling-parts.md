## Breaking changes

### Subclasses of `wh-imgedit` and `wh-fileedit` can't call `attachInternals()`
`wh-imgedit` and `wh-fileedit` (`ImgEditElement` and `FileEditElement` in `@webhare/forms`) now use their
`ElementInternals` themselves, for the new `filled` state. `attachInternals()` can only be called once per element,
so a subclass that calls it itself now gets an error. Use the new protected `internals` getter of `JSFormElement`
instead, which attaches the internals on first use and is shared by the element and its subclasses.

## Publisher and siteprofiles
- The image upload field (`wh-imgedit`) can be restyled further from outside its shadow DOM, eg. as a single row with
  the filename, a small thumbnail and a delete button. Existing sites look the same, the new elements are hidden by
  default:
  - New parts: `images` (the container), `filled` (an image, next to the existing `image`), `thumbnail` (the `<img>`)
    and `explain` (the upload explanation).
  - A `filename` part in each image and a 'Select file' `selectbutton` part in the upload placeholder. Show them with
    eg. `wh-imgedit::part(filename) { display: block }`. The button's text can be changed with
    `ImgEditElement.setTexts({ selectFile })`.
  - `wh-imgedit` and `wh-fileedit` have a `filled` custom state while a file is set, so you can style the field or its
    group, eg. `.wh-form__fieldgroup:has(wh-imgedit:state(filled))`. Browsers before Chrome 125 and Safari 17.4 don't
    support custom states, so keep the default styling usable without it.
- The upload placeholder of `wh-imgedit` is now announced as a button and can be activated with Enter or Space.
