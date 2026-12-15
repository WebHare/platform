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
- `attachInternals()` of a `JSFormElement` (eg. `wh-imgedit` and `wh-fileedit`) can be called more than once and always
  returns the same `ElementInternals`, so a subclass can use them next to its base class.
