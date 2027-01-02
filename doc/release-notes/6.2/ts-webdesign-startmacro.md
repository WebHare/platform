## Publisher and siteprofiles

- Dynamic pages with a `startMacro`, including the SAML IDP and SP endpoints, now also work in sites with a TypeScript
  webdesign. As in HareScript webdesigns, their output isn't wrapped in the webdesign. Known limitations in these sites:
  - A `startMacro` that ends with `TerminateScript()` isn't supported yet and gives an error.
  - Calling `RunPage()` or `RunPageWithContents()` on a webdesign, eg. one opened with `GetWebDesign()`, isn't supported
    yet and gives an error. To show a page in the webdesign, use an object deriving from `DynamicPageBase` and call its
    `RunPage()`.
  - A status code set with `AddHTTPHeader("Status", ...)` is ignored if the response is a page in the webdesign: the
    visitor gets a 200. This also applies to page objects and routers. Use `AbortWithHTTPError` to return an error.
