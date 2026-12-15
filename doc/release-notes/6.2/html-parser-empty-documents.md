## Breaking changes

### `MakeXMLDocumentFromHTML` no longer adds a paragraph to empty documents
`MakeXMLDocumentFromHTML` and `MakeXMLDocument` now parse the whole document at once, instead of in chunks. This fixes
HTML documents in which a `</script>` crossed a 16KB boundary: the rest of the document ended up inside the script.

This changes the result for some HTML documents:

- Empty and whitespace-only documents now give `<html><body></body></html>`. They gave
  `<html><body><p> </p></body></html>` (with `noimplied`: just `<p> </p>`). So `doc->body` now always exists, and
  `doc->body->innerhtml` of an empty document is now an empty string instead of `<p> </p>`.
- With `noimplied`, a fragment with several top-level elements (eg. `<p>a</p><p>b</p>`) now keeps the elements after
  the first one, nested in the first one. They were dropped.

Code that checks for the `<p> </p>` of an empty document, eg. to detect empty rich text, should check for an empty body
instead.
