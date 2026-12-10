import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { wrd } from "@webhare/wrd";
import { ACMEChallengeHandlerBase, type ACMEChallengeHandlerFactory } from "@mod-platform/js/certbot/acmechallengehandler";
import { acme, testCertificate } from "@mod-platform/js/certbot/certbot";
import { doRequestACMECertificate, getCertifiableHostNames, getCertificateKeyPairAlgorithm, getProviderForDomains } from "@mod-platform/js/certbot/internal/certbot";
import { listStoredKeyPairs, openStoredKeyPair } from "@mod-platform/js/webserver/keymgmt";
import { loadlib } from "@webhare/harescript";
import {
  applyConfiguration,
  backendConfig,
  importJSFunction,
  lockMutex,
  logDebug,
  logError,
  resolveResource,
  ResourceDescriptor,
  type LoggableRecord,
} from "@webhare/services";
import type { TaskRequest, TaskResponse } from "@webhare/tasks";
import { getAllModuleYAMLs } from "@webhare/services/src/moduledefparser";
import { addDuration, pick, throwError, toCamelCase, type ToSnakeCase } from "@webhare/std";
import { listDirectory } from "@webhare/system-tools";
import { beginWork, db, onFinishWork } from "@webhare/whdb";
import { openFolder, whfsType } from "@webhare/whfs";
import { stat, unlink } from "node:fs/promises";

type StoredKeyPairProps = Awaited<ReturnType<typeof listStoredKeyPairs>>[0];
type StoredKeyPair = Awaited<ReturnType<typeof openStoredKeyPair>>;

async function getBestCertificateForHost(keyPairs: StoredKeyPairProps[], hostname: string) {
  let bestCert: StoredKeyPair | null = null;
  const name = hostname.toLowerCase();
  for (const { id, hasCertificate } of keyPairs) {
    if (!hasCertificate)
      continue;
    const keyPair = await openStoredKeyPair(id);
    const isMatch = await isCertificateForHostname(keyPair, name);
    if (isMatch) {
      if (bestCert) {
        const bestCertValidTo = await bestCert.getValidTo();
        const keyPairValidTo = await keyPair.getValidTo();
        if (bestCertValidTo && (!keyPairValidTo || bestCertValidTo >= keyPairValidTo))
          continue;
      }
      bestCert = keyPair;
    }
  }
  return bestCert;
}

async function isCertificateForHostname(keyPair: StoredKeyPair, hostname: string) {
  const name = hostname.toLowerCase();
  const dnsNames = await keyPair.getDNSNames();
  if (dnsNames.includes(name))
    return true;

  const firstname = hostname.split(".")[0];

  /* Check for matches with wildcard dnsaltnames
      a.b.c matches *.b.c
      *.b.c matches *.b.c
      x.a.b.c does not match *.b.c
      a.*.c does not match *.b.c
  */
  for (const sname of dnsNames)
    if (sname.startsWith("*.") && name === firstname + sname.substring(1))
      return true;

  return false;
}

export type CertificateRequestResult = {
  provider?: { id: number; domain: string };
} & ({
  /** The request was successful */
  success: true;
  /** The id of the certificate/key pair that was updated/created */
  certificateId: number;
  /** For staging requests, the result certificate */
  certificate?: string;
  /** For staging requests, the result private key */
  privateKey?: string;
} | {
  /** The request was not successful */
  success: false;
  /** The error code */
  error: "nodomains" | "certificateobsolete" | "noprovider" | "noproviderdirectory" | "hostnotlocal" | "hostconnecterror" | "requesterror" | "testerror" | "error" | "stillvalid" | "storeerror";
  /** Error message */
  errorMessage?: string;
  /** Worth retrying? */
  isTemporary?: boolean;
  /** Additional error data */
  errorData?: string;
});

type CertificateRequestData = {
  certificateId?: number;
  domains?: string[];
  isRenewal?: boolean;
  staging?: boolean;
  testOnly?: boolean;
};

type CertificateRequestTaskData = CertificateRequestData & {
  debug?: boolean;
};

type DebugCallback = (record: LoggableRecord) => void;

//Implements task platform:requestcertificate
export async function requestCertificateTask(req: TaskRequest<ToSnakeCase<CertificateRequestTaskData>, CertificateRequestResult>): Promise<TaskResponse> {
  const taskdata = toCamelCase(req.taskdata);
  const { debug: enableDebug, ...requestData } = taskdata;
  const debug = enableDebug ? (record: LoggableRecord) => logDebug("platform:certbot", record) : undefined;
  const result = await requestACMECertificate(requestData, debug);
  if (result.success === false) {
    if (result.error === "stillvalid")
      return req.resolveByCompletion(result);
    else if (result.isTemporary)
      return req.resolveByTemporaryFailure(result.errorMessage || "Unknown temporary error", { result });
    else
      return req.resolveByPermanentFailure(result.errorMessage || "Unknown error", { result });
  } else {
    return req.resolveByCompletion({
      success: true,
      certificateId: 0,
      //NOTE only part of the response for staging requests as we don't store the actual certificate then
      certificate: result.certificate,
      privateKey: result.privateKey,
    });
  }
}

export async function requestACMECertificate(taskdata: CertificateRequestData, debug?: DebugCallback): Promise<CertificateRequestResult> {
  await beginWork();

  // Find the domains to request certificates for
  const domains = taskdata.domains ?? [];
  const storedKeyPair = taskdata.certificateId ? await openStoredKeyPair(taskdata.certificateId) : null;
  if (storedKeyPair && taskdata.isRenewal) {
    //if we're actually renewing we should always ignore the retryRenewalAfter we stored during renewcertbot periodic check
    const checkResult = await storedKeyPair.shouldRenewThisKey({ staging: taskdata.staging });
    if (!checkResult.shouldRenew) {
      let errorData: string | undefined = undefined;
      if (checkResult.validUntil)
        errorData = `Valid until ${checkResult.validUntil.toString()}`;
      if (checkResult.retryAfter)
        errorData = errorData ? `${errorData} (retry after ${checkResult.retryAfter.toString()})` : `Retry after ${checkResult.retryAfter.toString()}`;
      return {
        success: false,
        error: "stillvalid",
        errorData,
      };
    }
  } else if (taskdata.certificateId && !storedKeyPair)
    return {
      success: false,
      error: "nodomains",
      errorMessage: "Certificate not found",
      errorData: taskdata.certificateId.toString(),
    };
  if (!domains.length && storedKeyPair)
    domains.push(...(await storedKeyPair.getDNSNames()));

  // Check the requested domains with the certificate
  const allCerts = await listStoredKeyPairs();
  const allHostnames = await getCertifiableHostNames();
  const requestDomains: string[] = [];
  const skippedDomains: string[] = [];
  let setupReplacement = 0;
  for (const host of domains) {
    if (storedKeyPair) {
      const best = await getBestCertificateForHost(allCerts, host);
      if (best && best.id !== storedKeyPair.id) {
        skippedDomains.push(`Certificate '${best.name}' for '${host}'`);
        setupReplacement = best.id;
        continue;
      }
    }

    if (!host.startsWith("*.") && !allHostnames.includes(host.toUpperCase())) {
      skippedDomains.push(`Hostname '${host}' is no longer hosted here`);
      continue;
    }

    requestDomains.push(host);
  }
  if (!requestDomains.length) {
    if (storedKeyPair) {
      // We are no longer hosting this site
      // Link the port up to a new key/certificate. note that this generally only happens on non-proxied WebHares that don't do SNI anyway
      const result = await db<PlatformDB>()
        .selectFrom("system.ports")
        .select("id")
        .where("keypair", "=", storedKeyPair.id)
        .executeTakeFirst();
      if (result) {
        if (!setupReplacement) {
          return {
            success: false,
            error: "certificateobsolete",
            errorMessage: `Certificate '${storedKeyPair.name}' is no longer needed here but still referred by a SSL port!`,
            errorData: skippedDomains.join("; "),
          };
        }
      }

      const certFolder = await openFolder(storedKeyPair.id);
      await certFolder.recycle();
      await db<PlatformDB>()
        .updateTable("system.ports")
        .where("keypair", "=", storedKeyPair.id)
        .set({ keypair: setupReplacement })
        .execute();
    }

    return {
      success: false,
      error: "nodomains",
      errorMessage: "No domains to request certificate for",
      errorData: skippedDomains.join("; "),
    };
  }

  // Find the relevant certificate provider
  const { provider, directory } = await getProviderForDomains(requestDomains, taskdata.staging);
  if (!provider)
    return {
      success: false,
      isTemporary: true,
      error: "noprovider",
      errorMessage: `No matching certificate provider found for domains ${requestDomains.join(", ")} `,
      errorData: requestDomains.join(", "),
    };
  if (!directory)
    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: false,
      isTemporary: true,
      error: "noproviderdirectory",
      errorMessage: `No directory for provider ${provider.issuerDomain}`,
      errorData: provider.issuerDomain,
    };

  const keyPairAlgorithm = getCertificateKeyPairAlgorithm(provider.keyPairAlgorithm);

  let keyPair: CryptoKeyPair | undefined = undefined;
  if (provider.accountPrivatekey)
    keyPair = await acme.CryptoKeyUtils.importKeyPairFromPemPrivateKey(await provider.accountPrivatekey.file.text());

  // Check if any of the domains is a wildcard domain (in which case we need to use DNS challenge) and if all non-wildcard
  // domains are reachable
  let wildcard = false;
  for (const domain of requestDomains) {
    if (domain.includes("*")) {
      wildcard = true;
    } else if (!provider.skipConnectivityCheck) {
      const myUuid = await loadlib("mod::system/lib/internal/webserver/config.whlib").GenerateWebserverUUID();
      try {
        const response = await fetch(`http://${domain}/.webhare/direct/system/uuid.shtml`, { signal: AbortSignal.timeout(2000) });
        if (!response.ok)
          return {
            provider: { id: provider.wrdId, domain: provider.issuerDomain },
            success: false,
            error: "hostconnecterror",
            errorMessage: `Error while checking domain '${domain}' connectivity: ${response.statusText.substring(0, 512) || "Unknown error"}`,
            errorData: response.statusText.substring(0, 512) || "Unknown error",
          };
        const serverUuid = await response.text();
        if (serverUuid !== myUuid) {
          debug?.({ "#what": "Server mismatch", myUuid, serverUuid });
          return {
            provider: { id: provider.wrdId, domain: provider.issuerDomain },
            success: false,
            error: "hostnotlocal",
            errorMessage: `Domain '${domain}' not hosted by this installation`,
            errorData: domain,
          };
        }
      } catch (e) {
        return {
          provider: { id: provider.wrdId, domain: provider.issuerDomain },
          success: false,
          error: "hostconnecterror",
          errorMessage: `Error while checking domain '${domain}' connectivity: ${(e as Error).message}`,
          errorData: (e as Error).message,
        };
      }
    }
  }

  // Request the certificate
  using mutex = await lockMutex(`platform:certbot`);
  void (mutex);

  let result: Awaited<ReturnType<typeof doRequestACMECertificate>>;
  try {
    debug?.({
      "#what": "request",
      directory,
      domains: requestDomains,
      provider: provider.issuerDomain,
      keyPairAlgorithm,
      // For wildcard certificates, use dns-01, otherwise use http-01 challenges
      dnsChallenge: wildcard,
      httpChallenge: !wildcard,
      skippedDomains,
    });
    result = await doRequestACMECertificate(directory, requestDomains, {
      emails: provider.email ? [provider.email] : undefined,
      keyPair,
      keyPairAlgorithm,
      kid: provider.eabKid ? provider.eabKid : undefined,
      hmacKey: provider.eabHmackey ? provider.eabHmackey : undefined,
      updateDnsRecords: wildcard ? updateDnsRecords.bind(null, provider.acmeChallengeHandler, debug) : undefined,
      updateHttpResources: !wildcard ? updateHttpResources.bind(null, provider.acmeChallengeHandler, debug) : undefined,
      cleanup: cleanup.bind(null, provider.acmeChallengeHandler, debug),
    });
  } catch (e) {
    logError(e as Error);

    let errorData = (e as Error).message;
    //FIXME: Maybe have the acme client throw the error in a nice error structure instead of having to string match the error and parse the error text as JSON?
    if (errorData.startsWith(`Order status is "invalid"\n`)) {
      // The error thrown is `Order status is "invalid"\n${JSON.stringify(latestOrderResponse, null, 2)}` and we're
      // interested in the latestOrderResponse. That doesn't contain the error itself, but we can request that by fetching
      // the authorization url.
      try {
        const order = JSON.parse(errorData.substring(26)) as acme.AcmeOrderObjectSnapshot;
        // Fetch the (first) authorization status
        const response = await fetch(order.authorizations[0]);
        if (response.ok) {
          const authorization = await response.json() as acme.AcmeAuthorizationObjectSnapshot;
          // The 'error' field (which contains the actual challenge validation error) is not defined in AcmeChallengeObjectSnapshot
          const error = authorization.challenges
            .filter(_ => "error" in _)
            .map(_ => _.error)[0] as { "type": string; "detail": string; "status": number } | undefined;
          // Use the error detail as the actual error data
          if (error)
            errorData = error.detail;
        }
      } catch (_) { }
    }
    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: false,
      error: "requesterror",
      errorMessage: (e as Error).message,
      errorData,
    };
  }

  const certificate = result.certificate;
  const certKeyPair = await acme.CryptoKeyUtils.exportKeyPairToPem(result.certKeyPair);
  const accountKeyPair = await acme.CryptoKeyUtils.exportKeyPairToPem(result.accountKeyPair);

  // Check the certificate
  const test = await testCertificate(certificate, { privateKey: certKeyPair.privateKey, checkFullChain: !taskdata.staging && !taskdata.testOnly });
  if (!test.success) {
    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: false,
      isTemporary: true,
      error: "testerror",
      errorMessage: `Invalid certificate received: ${test.error}`,
      errorData: test.error,
    };
  }

  if (taskdata.staging || taskdata.testOnly) {
    // Don't actually update the certificate and private keys, but return them in the task result for inspection
    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: true,
      certificateId: 0,
      certificate,
      privateKey: certKeyPair.privateKey,
    };
  }

  try {
    // Store the certificate and its private key
    let certFolder = storedKeyPair ? await openFolder(storedKeyPair.id, { allowMissing: true }) : null;
    if (!certFolder) {
      // Create the certificate folder
      const keystore = await (await openFolder("/webhare-private/system")).ensureFolder("keystore");
      certFolder = await keystore.createFolder(`certbot-${requestDomains[0]}`.replaceAll("*", "_wildcard") + "-" + new Date().toISOString().slice(0, -5).replaceAll(/[-:]/g, "").replace("T", "-"));
    }
    const certFile = await certFolder.ensureFile("certificatechain.pem", { type: "platform:filetypes.plaintext" });
    await certFile.update({ data: await ResourceDescriptor.from(certificate) });
    const certKeyPairFile = await certFolder.ensureFile("privatekey.pem", { type: "platform:filetypes.plaintext" });
    await certKeyPairFile.update({ data: await ResourceDescriptor.from(certKeyPair.privateKey) });

    // Clear current renewalinfo, the certbot task will refresh this
    await whfsType("platform:system.keystorefolder").set(certFolder.id, {
      renewalInfo: "",
      renewWindowStart: "",
      renewWindowEnd: "",
      retryRenewalAfter: "",
    });

    // Store the account private key if new or updated
    const resource = await ResourceDescriptor.from(accountKeyPair.privateKey);
    if (!provider.accountPrivatekey || provider.accountPrivatekey.hash !== resource.hash)
      await wrd("system:config").update("certificateProvider", provider.wrdId, { accountPrivatekey: resource });

    onFinishWork({
      onCommit: async () => applyConfiguration({ subsystems: ["webserver"], source: "platform:requestcertificate" })
    });

    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: true,
      certificateId: certFolder.id,
    };
  } catch (e) {
    logError(e as Error);
    return {
      provider: { id: provider.wrdId, domain: provider.issuerDomain },
      success: false,
      error: "storeerror",
      errorMessage: (e as Error).message,
      errorData: (e as Error).message,
    };
  }
}

async function updateDnsRecords(acmeChallengeHandler: string, debug: DebugCallback | undefined, dnsRecord: acme.DnsTxtRecord[]) {
  const handler = await createACMEChallengeHandler(acmeChallengeHandler, debug);

  try {
    await handler.setupDNSChallenge(dnsRecord);
    debug?.({ "#what": "update dns records", dnsRecords: dnsRecord.map(_ => pick(_, ["domain", "name"])) });
  } catch (e) {
    logError(e as Error);
    debug?.({ "#what": "update dns records error", dnsRecords: dnsRecord.map(_ => pick(_, ["domain", "name"])), error: (e as Error).message });
    throw e;
  }
}

async function updateHttpResources(acmeChallengeHandler: string, debug: DebugCallback | undefined, httpResource: acme.HttpResource[]) {
  const handler = await createACMEChallengeHandler(acmeChallengeHandler, debug);

  try {
    await handler.setupHTTPChallenge(httpResource);
    debug?.({ "#what": "update http resources", httpResources: httpResource.map(_ => pick(_, ["domain", "name"])) });
  } catch (e) {
    logError(e as Error);
    debug?.({ "#what": "update http resources error", httpResources: httpResource.map(_ => pick(_, ["domain", "name"])), error: (e as Error).message });
  }
}

async function cleanup(acmeChallengeHandler: string, debug: DebugCallback | undefined, challenge: {
  dnsRecords?: acme.DnsTxtRecord[];
  httpResources?: acme.HttpResource[];
}) {
  const handler = await createACMEChallengeHandler(acmeChallengeHandler, debug);

  if (challenge.httpResources) {
    debug?.({ "#what": "cleanup http resources", httpResources: challenge.httpResources.map(_ => _.name) });
    try {
      await handler.cleanupHTTPChallenge(challenge.httpResources);
    } catch (e) {
      logError(e as Error);
    }
  }
  if (challenge.dnsRecords) {

    debug?.({ "#what": "cleanup dns records", dnsRecords: challenge.dnsRecords.map(_ => _.name) });
    try {
      await handler.cleanupDNSChallenge(challenge.dnsRecords);
    } catch (e) {
      logError(e as Error);
    }
  }
}

async function createACMEChallengeHandler(acmeChallengeHandler: string, debug: DebugCallback | undefined) {
  // Initialize the ACME challenge handler
  debug?.({ "#what": "initialize challenge handler", acmeChallengeHandler });
  const handlerContext = { debug: Boolean(debug) };
  const module = acmeChallengeHandler.split(":")[0];
  const handler = acmeChallengeHandler.substring(module.length + 1);
  for (const modyml of await getAllModuleYAMLs())
    if (modyml.module === module && modyml.acmeChallengeHandlers)
      if (handler in modyml.acmeChallengeHandlers) {
        const onCreate = modyml.acmeChallengeHandlers[handler].onCreateHandler || modyml.acmeChallengeHandlers[handler].handlerFactory || throwError(`ACME challenge handler '${acmeChallengeHandler}' must have a handlerFactory or onCreateHandler`);
        const factory = resolveResource(modyml.baseResourcePath, onCreate);
        return (await importJSFunction<ACMEChallengeHandlerFactory>(factory))(handlerContext);
      }
  return new ACMEChallengeHandlerBase(handlerContext);
}

export async function cleanupOutdatedHttpResources(debug?: boolean) {
  const cacheFiles = await listDirectory(`${backendConfig.dataRoot}caches/platform/acme/`, { allowMissing: true });
  // Delete http challenge resources older than one hour
  const threshold = addDuration(new Date(), { hours: -1 });
  const httpResources: string[] = [];
  for (const file of cacheFiles) {
    if (file.name.startsWith("."))
      continue;
    if ((await stat(file.fullPath)).mtime < threshold) {
      httpResources.push(file.name);
      await unlink(file.fullPath);
    }
  }
  if (debug)
    logDebug("platform:certbot", { "#what": "cleaned up outdated http resources", httpResources });
}
