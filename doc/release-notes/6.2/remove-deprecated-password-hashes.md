## Breaking changes

### MD5, NETASP-SHA1 and LCR password hashes are no longer supported
WebHare no longer accepts password hashes starting with `MD5:`, `NETASP-SHA1:` or `LCR:` (MD5 and DES `crypt`).
Users whose stored password uses one of these hashes can no longer log in with that password, and writing such a hash
to a WRD password or authentication settings attribute now throws. These hashes were usually imported from older
systems. The `WHBF:` hashes that WebHare creates itself are not affected.

Run `wh deprecationscan` *before* upgrading: it lists the WRD attributes that still contain these hashes. The upgraded
WebHare no longer reports them. Let the affected users reset their password, or set a new one for them.
