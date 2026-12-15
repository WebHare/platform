## Breaking changes

### Images in the rich text editor are uploaded through the form field or Tollium component
The rich text editor no longer uploads images through the `GetUploadedFileFinalURL` RPC of the
`/wh_services/publisher/forms` service. That RPC has been removed: anyone could use it to store any file on a site's
domain. Images that are pasted, dropped or selected with the image button are now uploaded with `@webhare/upload` through
the editor's owner, which only accepts PNG, JPEG, GIF, WebP and AVIF images of at most 20 MB. The server checks the
uploaded data itself, not the type the browser declares.

- An RTD field in a form only accepts images if its RTD type allows images (a block style with `img` in its
  `textstyles`)
- Tollium's RTE accepts images only when it is enabled, not readonly and, if it has a structure, one of its block
  styles allows images

If a virus scanner is configured, uploaded images are scanned too and refused if the scan fails.

Code that creates an editor itself with `createRTE` from `@mod-tollium/web/ui/components/richeditor` must pass an
`onUploadImage` option to store added images. Without it the image button is disabled and pasted images are removed.
Code that called `GetUploadedFileFinalURL` directly must upload through a form field or Tollium component instead.
