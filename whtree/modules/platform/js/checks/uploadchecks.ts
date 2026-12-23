import type { CheckFunction, CheckResult } from "@webhare/services";
import { formatSizeDown, getUploadDiskStatus, type UploadDiskStatus } from "@webhare/services/src/uploadlimits";

/** Describe a limit. A part that is 0 is switched off
 * @param gigabytes - Number of GBs
 * @param percent - Percentage of the disk
 * @param conjunction - How to join the two
 */
function describeLimit(gigabytes: number, percent: number, conjunction: "and" | "or"): string {
  return [gigabytes > 0 ? `${gigabytes} GB` : "", percent > 0 ? `${percent}%` : ""].filter(Boolean).join(` ${conjunction} `);
}

/** Get the dashboard issues for the state of the disk that receives uploads
 * @param status - State of the disk, from getUploadDiskStatus
 * @returns An issue if the free space is below the warning level, or if all uploads are refused
 */
export function getUploadDiskIssues(status: UploadDiskStatus): CheckResult[] {
  if (status.state === "ok")
    return [];

  const { limits } = status;
  const free = `Only ${formatSizeDown(status.freeBytes)} (${(Math.floor(status.freePercent * 10) / 10).toFixed(1)}%) of disk space is free.`;
  if (status.state === "blocked") {
    const reserve = describeLimit(limits.reserveGB, limits.reservePercent, "and");
    return [
      {
        type: "platform:uploads.diskspace.blocked",
        messageText: `${free} All uploads are refused, except files uploaded in the backend by sysops, until more than ${reserve || "0 GB"} is free`,
        isCritical: true,
        jumpTo: null
      }
    ];
  }

  const reserve = describeLimit(limits.reserveGB, limits.reservePercent, "or");
  return [
    {
      type: "platform:uploads.diskspace.warning",
      messageText: `${free} Uploads larger than ${formatSizeDown(status.maxUploadBytes)} are refused, except files uploaded in the backend by sysops.${reserve ? ` All uploads will be refused when less than ${reserve} is free` : ""}`,
      isCritical: false,
      jumpTo: null
    }
  ];
}

/** Report on the dashboard that the disk that receives uploads is filling up */
export async function checkUploadDiskSpace(): Promise<CheckResult[]> {
  return getUploadDiskIssues(await getUploadDiskStatus());
}

checkUploadDiskSpace satisfies CheckFunction;
