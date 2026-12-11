## WRD
- The wrdauth plugin now encrypts its login proofs (`wrdauth_proof`), verification links (`CreateVerificationLink`,
  the `_ed` variable), second factor setup links (`_sr`) and the cookie for logins through an access rule
  (`<cookiename>-<schemaid>_e`) with AES-GCM (`EncryptForThisServer` with the WRD schema's domain secret as `secret`)
  instead of Blowfish. Servers that share a WRD schema and its domain secret can still process each other's links and
  cookies.
  - Visitors who are logged in to a page protected by an access rule have to log in again after the upgrade.
  - Verification links sent by WebHare 6.1 and older keep working in 6.2.
