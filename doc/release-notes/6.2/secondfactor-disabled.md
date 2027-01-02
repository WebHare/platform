## Breaking changes

### Disabling two-factor authentication is logged as `platform:secondfactor.disabled`
Disabling a user's two-factor authentication in the authentication settings screen is now logged in the WRD audit
log as `platform:secondfactor.disabled` instead of `wrd:authsettings.disabletotp`. If you search or export the audit
log for `wrd:authsettings.disabletotp`, also look for the new type. Existing events keep their old type.
