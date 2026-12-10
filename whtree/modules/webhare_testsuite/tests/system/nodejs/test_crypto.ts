import * as test from "@mod-webhare_testsuite/js/wts-backend";
import { lookupKey } from "@mod-platform/js/webserver/keymgmt";
import { getCertificateKeyPairAlgorithm } from "@mod-platform/js/certbot/internal/certbot";

async function testKeyLookup() {
  const key1 = await lookupKey("C=GR, O=Hellenic Academic and Research Institutions CA, CN=HARICA TLS RSA Root CA 2021", { offline: true });
  test.eq(/^-----BEGIN CERTIFICATE-----\n.*\n-----END CERTIFICATE-----\n/s, key1?.pem);
  test.assert(await lookupKey("C=GR, L=Athens, O=Hellenic Academic and Research Institutions Cert. Authority, CN=Hellenic Academic and Research Institutions RootCA 2015", { offline: true }));

  //testExternalKeyLookup in test_externals.ts will try certs not in the root store
}

async function testCertificateKeyPairAlgorithm() {
  //The default is 'rsa-3072', an explicitly configured algorithm is used as is
  test.eq("rsa-3072", getCertificateKeyPairAlgorithm(null));
  test.eq("rsa-3072", getCertificateKeyPairAlgorithm(""));
  test.eq("rsa", getCertificateKeyPairAlgorithm("rsa"));
  test.eq("rsa-3072", getCertificateKeyPairAlgorithm("rsa-3072"));
  test.eq("rsa-4096", getCertificateKeyPairAlgorithm("rsa-4096"));
  test.eq("ec", getCertificateKeyPairAlgorithm("ec"));
}

test.runTests([
  testKeyLookup,
  testCertificateKeyPairAlgorithm
]);
