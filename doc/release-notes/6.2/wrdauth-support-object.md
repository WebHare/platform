## Breaking changes

### WRDAuth support objects can only customize SAML
`LookupOIDCLogin`, `GetOIDCLoginName`, `LookupLogin` and `Login` have been removed from `WRDAuthSupportBase`, the base
class for HareScript support objects (`supportobjectname`).

- Overrides of these functions still compile but are ignored. WebHare already ignored overrides of `LookupOIDCLogin`
  and `Login`, but still used `LookupLogin`. Search your modules for `WRDAuthSupportBase` to find them.
- Code that calls the removed functions, eg. `WRDAuthSupportBase::Login(...)`, no longer compiles.

Use a TypeScript `AuthCustomizer` (`customizer`) instead: implement `processOpenIdAuth` to replace `LookupOIDCLogin` and
`lookupUsername` to replace `LookupLogin`. The `LookupLogin` function of the wrdauth plugin itself doesn't use the
customizer and now only finds accounts by their own login name.

`GetSAMLSPConfig` and `GetSAMLIDPConfig` can still be overridden, and the wrdauth plugin's own `LookupLogin` and `Login`
functions still exist.
