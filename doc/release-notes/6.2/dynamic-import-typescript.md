## Breaking changes

### `import()` in backend TypeScript now loads through `require()`
A dynamic `import()` in TypeScript code that runs in the backend (`wh run`, services, tests) used to be handled by
Node's own ES module loader, which doesn't know about WebHare's TypeScript support. Importing a TypeScript file that way
failed on enums (`TypeScript enum is not supported in strip-only mode`) or on `.js` paths that only exist as `.ts`, and
otherwise gave a second copy of the library that hot module reloading could not see or reload.

`import()` is now compiled to a `require()` wrapped in a promise, so it gives the same library instance as a static
`import` or `require()` of the same file, and the imported library is reloaded when it changes like any other.
`await import("./mylib.ts")` can now be used in backend code, and the `require()` calls that were only there to work
around this can be replaced.

What may need a change:
- An npm package that is an ES module using top-level `await` can no longer be loaded with `import()`. It fails with
  `require() cannot be used on an ESM graph with top-level await`. Other ES module packages still load, also those that
  only have an `import` entry in the `exports` of their `package.json`.
- The published `@webhare/tsrun` package now needs Node.js 22.15.0 or newer. Older versions can't load
  those packages with only an `import` entry this way.
- `import()` takes a path, a package name or a `file:` URL string. A `URL` object or a `data:` URL is no longer
  accepted: pass `url.href` or a path instead. A query or hash on a `file:` URL is ignored, so adding `?v=2` no longer
  gives a fresh copy of the library.
- The argument of `import()` is evaluated slightly later, and can't contain an `await`: ``import(`./${await getName()}.ts`)``
  makes the whole file fail to load with a `SyntaxError`. Store the path in a `const` first and `import()` that, also if
  the variable you pass is changed right after the call.
- Every `import()` returns a new namespace object, so `await import("x") === await import("x")` is no longer true. The
  exports in it are the same ones.
- The imported namespace is now the one a static `import * as` of the same package gives. For some CommonJS packages
  this differs slightly from what Node's ES module loader returned, eg. `(await import("maxmind")).default.default` no
  longer exists.
- For a package that has both an `import` and a `require` entry in its `exports`, `import()` now loads the `require`
  (CommonJS) version, the same one a static `import` gets.

As a side effect, a static `import` or a `require()` of an ES module package that only has an `import` entry in its
`exports` now works too.

This doesn't affect frontend code: `import()` in asset packs is still handled by the bundler.
