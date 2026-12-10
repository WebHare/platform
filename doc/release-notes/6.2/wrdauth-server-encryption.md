## WRD
- The wrdauth plugin now encrypts its login proofs (`wrdauth_proof`), verification links (`CreateVerificationLink`,
  the `_ed` variable) and second factor setup links (`_sr`) with AES-GCM (`EncryptForThisServer` with the WRD
  schema's domain secret as `secret`) instead of Blowfish. Servers that share a WRD schema and its domain secret can
  still process each other's links.
  - Verification links sent by WebHare 6.1 and older keep working in 6.2.
