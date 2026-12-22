import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { whconstant_webserver_hstrustedportoffset, whconstant_webserver_indexpages, whconstant_webserver_ssl_trustedportoffset, whconstant_webserver_trustedportoffset, whconstant_webservertype_interface, whwebserverconfig_hstrustedportid, whwebserverconfig_rescueportid, whwebserverconfig_rescueportoffset, whwebserverconfig_rescuewebserverid, whwebserverconfig_ssl_trustedportid, whwebserverconfig_trustedportid } from "@mod-system/js/internal/webhareconstants";
import { LocalCache, lockMutex, toFSPath } from "@webhare/services";
import { CodeContext } from "@webhare/services/src/codecontexts";
import { getBasePort } from "@webhare/services/src/config";
import { appendToArray, regExpFromWildcards } from "@webhare/std";
import { db } from "@webhare/whdb";
import { execFile } from "node:child_process";
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

type WebServer = {
  id: number;
  defaultpages: string[];
  is_interface_webserver: boolean;
  baseurl: string;
  port: number;
  lowercasemode: boolean;
  forcehttps: boolean;
  forcehttpsport: number;
  type: number;
  diskfolder: string;
  stricttransportsecurity: number;
};

function isDefaultPort(url: URL) {
  return getActualPort(url) === (url.protocol === "https:" ? 443 : 80);
}
function getDefaultPort(url: URL): number {
  if (url.protocol === "https:")
    return 443;
  if (url.protocol === "http:")
    return 80;
  throw new Error(`Unknown protocol ${url.protocol} for URL ${url.href}`);
}

export function getActualPort(url: URL): number {
  return url.port ? parseInt(url.port, 10) : getDefaultPort(url); parseInt(url.port, 10);
}

export async function enumerateAllWebServers(minimalConfig: boolean): Promise<WebServer[]> {
  const rescueport = getBasePort();
  const hosts = [];
  hosts.push({
    id: whwebserverconfig_rescuewebserverid,
    defaultpages: whconstant_webserver_indexpages,
    is_interface_webserver: true,
    baseurl: `http://127.0.0.1:${rescueport}/`,
    port: whwebserverconfig_rescueportid,
    lowercasemode: true,
    forcehttps: false,
    forcehttpsport: 0,
    type: whconstant_webservertype_interface,
    diskfolder: "",
    stricttransportsecurity: 0
  });
  if (!minimalConfig) {
    const servers = await db<PlatformDB>().selectFrom("system.webservers")
      .selectAll()
      .where("type", "in", [0, whconstant_webservertype_interface])
      .execute();
    appendToArray(hosts, servers.map(server => {
      const unpackedbaseurl = new URL(server.baseurl);
      const forcehttps = server.port === null && server.baseurl.startsWith("https:");
      return {
        id: server.id,
        defaultpages: whconstant_webserver_indexpages,
        is_interface_webserver: server.type === whconstant_webservertype_interface,
        baseurl: server.baseurl,
        port: server.port || 0, //remapping null to 0 for HS compatibility
        lowercasemode: true,
        forcehttps: forcehttps,
        forcehttpsport: forcehttps ? getActualPort(unpackedbaseurl) : 0,
        type: server.type,
        diskfolder: server.diskfolder,
        stricttransportsecurity: server.stricttransportsecurity
      };
    }));
  }
  return hosts;
}

function getGlobalOrdering(hostname: string): number {
  if (!hostname.includes("*") && !hostname.includes("?")) //plain hostname
    return -1;
  if (hostname === "*")
    return 2;
  return hostname !== "" && hostname.endsWith('*') ? 0 : 1;
}


async function enrichWithListenHosts<H extends { baseurl: string; port: number; id: number }>(inhosts: H[], minimalConfig: boolean): Promise<Array<H & { hostname: string; listenhosts: string[] }>> {
  const hosts = new Array<H & { hostname: string; listenhosts: string[] }>;
  const aliaslist: Array<{ webserver: number; hostname: string }> = [];
  if (!minimalConfig) {
    appendToArray(aliaslist, await db<PlatformDB>().selectFrom("system.webservers_aliases")
      .select(["webserver", "hostname"])
      .where("explicit", "=", true)
      .execute());
  }
  for (const host of inhosts) {
    const unp = new URL(host.baseurl);
    const hostname = unp.hostname.toUpperCase();
    const listenhosts: string[] = [];
    if (host.port === 0) {
      listenhosts.push(hostname);
      for (const alias of aliaslist) {
        if (alias.webserver === host.id) {
          listenhosts.push(alias.hostname.toUpperCase());
        }
      }
    } else {
      listenhosts.push(`${hostname}${isDefaultPort(unp) ? "" : `:${unp.port}`}`);
      if (!isDefaultPort(unp))
        listenhosts.push(`*:${unp.port}`);
    }

    hosts.push({
      ...host,
      hostname: hostname.toLowerCase(),
      listenhosts: listenhosts
    });
  }
  for (const host of hosts) {
    host.listenhosts!.sort((lhs, rhs) => {
      const lhs_globalordering = getGlobalOrdering(lhs);
      const rhs_globalordering = getGlobalOrdering(rhs);
      if (lhs_globalordering !== rhs_globalordering) {
        return lhs_globalordering - rhs_globalordering;
      }
      if (lhs.length !== rhs.length)
        return lhs.length - rhs.length; // prefer shorter hostnames

      return lhs.toUpperCase() < (rhs.toUpperCase()) ? -1 : 1;
    });
  }
  return hosts;
}

export async function getHostedSites() {
  const webservers = await enumerateAllWebServers(false);
  const hosts = webservers.map(server => ({
    id: server.id,
    baseurl: server.baseurl,
    port: server.port,
    isinterface: server.is_interface_webserver
  }));
  const ports = await db<PlatformDB>().selectFrom("system.ports")
    .select(["id", "virtualhost", "port"])
    .execute();

  // Also mark our trusted port as a virtualhosted port
  ports.push({
    id: whwebserverconfig_trustedportid, // -2
    virtualhost: true,
    port: getBasePort() + whconstant_webserver_trustedportoffset
  }, {
    id: whwebserverconfig_ssl_trustedportid, // -7
    virtualhost: true,
    port: getBasePort() + whconstant_webserver_ssl_trustedportoffset
  }, {
    id: whwebserverconfig_hstrustedportid, // -6
    virtualhost: true,
    port: getBasePort() + whconstant_webserver_hstrustedportoffset
  }, { //and add the "rescue" port which simply hosts the WebHare backend
    id: whwebserverconfig_rescueportid, // -4
    virtualhost: false,
    port: getBasePort() + whwebserverconfig_rescueportoffset
  });

  return { hosts: await enrichWithListenHosts(hosts, false), ports };
}

const hostedSitesCache = new LocalCache<Awaited<ReturnType<typeof getHostedSites>>>;

/** Get the hosted sites, cached until the webserver configuration is reloaded */
export async function getCachedHostedSites() {
  return await hostedSitesCache.get("hostedsites", async () => {
    //Use our own context (and database connection): we may be invoked from a long-lived context whose connection would then stay open, or may be broken
    await using context = new CodeContext("platform:webserver.getCachedHostedSites");
    return {
      value: await context.run(() => getHostedSites()),
      ttl: 15 * 60 * 1000,
      masks: ["system:internal.webserver.didconfigreload"]
    };
  });
}

/** Check whether a URL points to a hostname explicitly configured for one of our webservers. Keep in sync with IsExplicitlyHostedURL in confighelpers.whlib
    @param hostinginfo - Hosting information as returned by getHostedSites
    @param url - URL to check
    @returns True if the hostname and port of the URL are explicitly configured. Hostnames that only match a wildcard alias aren't accepted, and neither
      are http: URLs for webservers that have a https: base URL */
export function isExplicitlyHostedURL(hostinginfo: Pick<Awaited<ReturnType<typeof getHostedSites>>, "ports"> & { hosts: Array<{ baseurl: string; port: number; listenhosts: string[] }> }, url: URL): boolean {
  const hostname = url.hostname.toUpperCase();
  if (!["http:", "https:"].includes(url.protocol) || hostname.includes("*"))
    return false;

  const port = getActualPort(url);
  //Ports with a negative id are for internal use, eg. the trusted ports
  const isVirtualPort = isDefaultPort(url) || (![80, 443].includes(port) && hostinginfo.ports.some(_ => _.id > 0 && _.virtualhost && _.port === port));
  return hostinginfo.hosts.some(host => {
    const base = new URL(host.baseurl);
    if (base.protocol === "https:" && url.protocol !== "https:")
      return false;
    if (host.port !== 0) //listens on its own port, listenhosts includes any non-default port
      return host.listenhosts.includes(isDefaultPort(url) ? hostname : `${hostname}:${port}`);
    //IPv6 addresses are listed without brackets if they're an alias
    return (host.listenhosts.includes(hostname) || host.listenhosts.includes(hostname.replace(/^\[(.*)\]$/, "$1"))) && (isVirtualPort || getActualPort(base) === port);
  });
}

export async function lookupWebserver(findhostname: string, findport: number) {
  const hostinginfo = await getHostedSites();

  //enumerate all our ports.. bit of a workaround as we may not know whether the host is IPv4 or IPv6
  findhostname = findhostname.toUpperCase();
  const ports = await hostinginfo.ports.filter(port => port.port === findport);

  if (ports.some(port => port.virtualhost) || (ports.length === 0 && [80, 443].includes(findport))) {
    const byhost = hostinginfo.hosts.find(server => server.listenhosts!.includes(findhostname));
    if (byhost)
      return byhost;

    const bywildcard = hostinginfo.hosts.find(server => regExpFromWildcards(server.listenhosts).test(findhostname));
    if (bywildcard)
      return bywildcard;
  }
  for (const port of ports) {
    if (port.virtualhost)
      continue; // skip virtualhosted ports

    const matchserver = hostinginfo.hosts.find(server => server.port === port.id);
    if (matchserver)
      return matchserver;
  }
  return null;
}

async function loadKeysAndCerts(keyPath: string, crtPath: string) {
  let keyPem: string | null = null;
  let keyObject: ReturnType<typeof createPrivateKey> | null = null;
  let certPem: string | null = null;
  let certObject: X509Certificate | null = null;

  // 2) Read and validate key/certificate using Node crypto APIs.
  try {
    keyPem = await readFile(keyPath, "utf8");
    keyObject = createPrivateKey({ key: keyPem, format: "pem" });
  } catch {
    keyPem = null;
    keyObject = null;
  }

  try {
    certPem = await readFile(crtPath, "utf8");
    certObject = new X509Certificate(certPem);
  } catch {
    certPem = null;
    certObject = null;
  }

  return { keyPem, keyObject, certPem, certObject };
}

/** Ensure the fallback certificate is present, update if necessary. We keep the ceritificate on disk
 * do we won't require WHFS to exist before being able to generate a webserver configuration whose trusted
 * port relies on this certificate.
 */
export async function ensureFallbackCertficate() {
  using lock = await lockMutex("platform:fallback-certificate");
  void (lock);

  // 1) Resolve paths for fallback-certificate.key and fallback-certificate.crt.
  const keyRootPath = toFSPath("storage::platform/misc/fallback-certificate");
  const keyPath = `${keyRootPath}.key`;
  const crtPath = `${keyRootPath}.crt`;
  const renewBeforeMs = 30 * 24 * 60 * 60 * 1000;

  const runExecFile = promisify(execFile);

  const { keyPem, keyObject, certPem, certObject } = await loadKeysAndCerts(keyPath, crtPath);

  // 3) Check certificate health: parse validity, expiry window, and key/cert match.
  const now = Date.now();
  const validFrom = certObject?.validFromDate?.getTime() ?? 0;
  const validTo = certObject?.validToDate?.getTime() ?? 0;
  const certificateIsNearExpiry = certObject ? validTo <= (now + renewBeforeMs) : true;
  const certificateIsNotYetValid = certObject ? validFrom > now : true;

  let certificateMatchesKey = false;
  if (certObject && keyObject) {
    try {
      const certPublicKeyDer = certObject.publicKey.export({ format: "der", type: "spki" });
      const keyPublicKeyDer = createPublicKey(keyObject).export({ format: "der", type: "spki" });
      certificateMatchesKey = certPublicKeyDer.equals(keyPublicKeyDer);
    } catch {
      certificateMatchesKey = false;
    }
  }

  // 4) Regenerate key/certificate with openssl when missing, invalid, or near expiry.
  const shouldRegenerateKey = !keyPem || !keyObject;
  const shouldRegenerateCertificate = !certPem
    || !certObject
    || certificateIsNearExpiry
    || certificateIsNotYetValid
    || !certificateMatchesKey;

  if (!shouldRegenerateKey && !shouldRegenerateCertificate)
    return { keyPem, certPem };

  // 5) Ensure target directory exists and enforce secure file permissions.
  await mkdir(dirname(keyRootPath), { recursive: true });

  if (shouldRegenerateKey) {
    await runExecFile("openssl", [
      "genpkey",
      "-algorithm", "RSA",
      "-pkeyopt", "rsa_keygen_bits:4096",
      "-out", keyPath
    ]);
    await chmod(keyPath, 0o600);
  }

  if (shouldRegenerateCertificate) {
    await runExecFile("openssl", [
      "req",
      "-new",
      "-x509",
      "-sha256",
      "-days", "825",
      "-key", keyPath,
      "-out", crtPath,
      "-subj", "/CN=WebHare Fallback Certificate"
    ]);
    await chmod(crtPath, 0o644);
  }

  const final = await loadKeysAndCerts(keyPath, crtPath);
  if (!final.keyPem || !final.certPem) {
    throw new Error("Failed to generate fallback certificate or key.");
  }

  return { keyPem: final.keyPem, certPem: final.certPem };
}
