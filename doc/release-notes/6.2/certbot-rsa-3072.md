## Security

### Certbot uses 3072-bit RSA keys by default
Certificate providers can now use 'RSA, 3072 bit' (`rsa-3072`) as key algorithm, next to EC, RSA 2048 bit and
RSA 4096 bit (WebHare backend > Web servers > Certificate providers, under 'Show advanced settings').

The default algorithm is now RSA with a 3072-bit key instead of 2048 bits. Providers using the default get 3072-bit
keys for new certificates and on the next renewal of existing ones, no action is needed. Providers explicitly set to
'RSA, 2048 bit', EC or RSA 4096 bit are not affected.
