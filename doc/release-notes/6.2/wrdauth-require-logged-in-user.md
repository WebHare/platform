## Other API additions
- The wrdauth page plugin (`getPlugin("platform:wrdauth")`) has a `requireUser()` method, the TypeScript version
  of `RequireLoggedInUser` in HareScript. It returns the id of the logged in user, or a redirect to the site's
  `loginPage` that a dynamic page's `onRenderContent` must return. After logging in, the user comes back to the page.
  `checkUser()` does the same check but returns where to send the user instead of a redirect response.
