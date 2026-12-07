## Publisher and siteprofiles
- A checkbox for a `boolean` member in a siteprofile's `editProps` now shows the member's title as its label next to
  the box, starting in the left column, in the properties dialog, the document editor and the versions app. A
  checkbox that gets its own `label` from the siteprofile keeps its title. A field with `layout: block` that isn't a
  block element itself (eg. a textedit) now also starts in the left column.

## Tollium
- `InsertLinesBefore`/`InsertLinesAfter` also insert the subcomponents of the inserted components, like
  `InsertComponentBefore`/`InsertComponentAfter` do.
