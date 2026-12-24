## Breaking changes

### Filters on `date` and `datetime` attributes refuse invalid values
In TypeScript, a WRD filter (`where()`, `match()`, `find()` and the match keys of `update()` and `upsert()`) on a `date`
or `datetime` attribute now always throws an error if a value has the wrong type, is an invalid `Date` or is `undefined`.
Before, this depended on the stored data, and an invalid `Date` on a `datetime` attribute never caused an error. Use
`null` to match entities without a value, and leave the member out of the object to not filter on it. Base attributes
such as `wrdCreated` and `wrdDateOfBirth` are not affected.
