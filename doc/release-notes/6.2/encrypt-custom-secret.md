## Services
- `EncryptForThisServer` and `DecryptForThisServer` in HareScript now accept a `secret` option, like
  `encryptForThisServer` and `decryptForThisServer` in TypeScript. Servers that share the secret can decrypt each
  other's data, in either language. The scope is still applied.
- The `secret` option of `encryptForThisServer` and `decryptForThisServer` in TypeScript must now be base64url
  encoded and is used the same way as the cluster's gcm secret. Data they encrypted with a `secret` before can't be
  decrypted anymore.
