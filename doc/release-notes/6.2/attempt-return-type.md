## Breaking changes

### `attempt()` in `@webhare/std` is typed by the promise or callback it gets
`attempt()` now takes the type of the promise or callback as its type parameter instead of the type of the result, so
explicit type arguments such as `attempt<number>(...)` need updating.

For a callback that returns a promise, the result type now also includes the fallback itself, as a callback that isn't
`async` can throw before returning its promise. `await` the result instead of passing it on as a promise, eg. returning
it from a function that isn't `async` but is declared to return a `Promise`, or calling `.then()` on it.
