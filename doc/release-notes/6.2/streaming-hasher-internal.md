## Breaking changes

### `CreateStreamingHasher` and `MakeHashFromStreamer` are no longer public
`wh::crypto.whlib` no longer exports `CreateStreamingHasher` and `MakeHashFromStreamer`. Use `GetHashForString` or
`GetHashForBlob` from the same library to hash a string or a blob.
