## Breaking changes

### libxml2 upgraded to 2.13.9
The libxml2 library used by HareScript's XML and HTML support (`wh::xml/dom.whlib`) was upgraded from 2.11.9 to 2.13.9.
This changes some results:

- `MakeXMLDocumentFromHTML` with an explicit `UTF-8` encoding (the default) now drops bytes that aren't valid UTF-8.
  Before, they were read as Latin-1 (eg. byte `E9` became `é`). Pass the right encoding, eg. `ISO-8859-1`, for such
  documents.
- Many messages returned by `GetParseErrors()` are worded differently, and some errors that followed from an earlier
  error are no longer reported. Code should not compare these messages.
