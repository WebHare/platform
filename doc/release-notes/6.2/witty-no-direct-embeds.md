## Breaking changes

### Witty templates can't embed `direct::` resources
`[embed direct::...]` (and embedding a `direct::` component from code) now fails, in both the HareScript and the
TypeScript Witty engine. Witty code can come from content, eg. a Witty block widget, and this allowed it to read any
file on disk. Embed templates through a `mod::` or relative path instead.
