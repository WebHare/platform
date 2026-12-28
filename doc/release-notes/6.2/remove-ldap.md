## Breaking changes

### HareScript LDAP support removed
`wh::dbase/ldap.whlib` has been removed, including `OpenLDAPConnection`, `OpenLDAPTransaction`, `SetLDAPSearchScope`
and `ParseDN`. You can no longer bind an LDAP server to a HareScript table. To query an LDAP server, call TypeScript
from HareScript with `CallJS` and use an LDAP client package such as `ldapts` there. To get the fields of a
certificate's subject or issuer, use the `subjectfields` and `issuerfields` cells returned by `DecodePEMFile` from
`wh::filetypes/pkcs.whlib` instead of parsing the `subject` or `issuer` string with `ParseDN`.
