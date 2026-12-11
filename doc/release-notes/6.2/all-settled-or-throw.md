## Other API additions
- `allSettledOrThrow()` in `@webhare/std`: waits for all promises like `Promise.allSettled()` and returns their values
  like `Promise.all()`, but only throws once every promise has settled (an `AggregateError` if more than one rejected)
