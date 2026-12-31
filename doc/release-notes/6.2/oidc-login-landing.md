## WRD

### OpenID logins are completed by TypeScript code
`/.wrd/endpoints/oidc.shtml`, the page that completed logins through an external OpenID provider, has been replaced by
`/.wh/auth/oidc`. The redirect URL registered at the provider doesn't change.

- `oidc.shtml` still exists in this release, but only redirects to the new page so that users who are logging in at their
  provider during the upgrade can complete their login. It will be removed in the next release.
- Successful OpenID logins are now recorded in the audit log as `platform:login` instead of `wrd:loginbyid:ok`. The
  event's `client` is the id of the provider (`wrdauthServer`).
- Failed OpenID logins are now recorded with the IP address and browser of the user.
