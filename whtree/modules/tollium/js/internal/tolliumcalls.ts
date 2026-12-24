import { toSnakeCase, type ToSnakeCase } from "@webhare/hscompat";
import { runInWork } from "@webhare/whdb";
import * as services from "@webhare/services";
import { MultiFileUploader, type UploadManifest } from "@webhare/upload";
import { pick } from "@webhare/std";

/** Create an upload session for files a user uploads to a Tollium component
 * @param manifest - The files to upload
 * @param options - Options
 * @param options.ignoreDiskLimits - Accept the upload even if the server is low on disk space
 * @returns Upload instructions in snake case, or the code of the refusal (in `refused`) if the server is too low on disk space
 */
export async function createUploadSession(manifest: ToSnakeCase<UploadManifest>, options?: { ignoreDiskLimits?: boolean }) {
  //verify its safe to transfer through HS without extra escaping:
  manifest satisfies ToSnakeCase<UploadManifest>;

  try {
    return toSnakeCase(await runInWork(() => services.createUploadSession(manifest, { ignoreDiskLimits: options?.ignoreDiskLimits })));
  } catch (e) {
    if (e instanceof services.UploadRefusedError)
      return { refused: e.code }; //the browser explains this to the user
    throw e;
  }
}

/** Upload files as a browser would, for tests
 * @param files - The files to upload
 * @param options - Options
 * @param options.ignoreDiskLimits - Accept the files even if the server is low on disk space. Defaults to true, as test uploads
 *   shouldn't fail because the machine running the tests is low on disk space
 */
export async function mockUpload(files: Array<{
  filename: string;
  data: services.WebHareBlob;
  fullpath?: string;
  mimetype?: string;
}>, { ignoreDiskLimits = true }: { ignoreDiskLimits?: boolean } = {}): Promise<Array<{
  filename: string;
  token: string;
  type: "file";
  fullpath?: string;
}>> {
  const filelist = [];
  for (const file of files)
    filelist.push(new File([await file.data.arrayBuffer()], file.filename, { type: file.mimetype ?? "application/octet-stream" }));

  const uploader = new MultiFileUploader(filelist);

  const howToUpload = await runInWork(() => services.createUploadSession(uploader.manifest, { ignoreDiskLimits }));

  //We get a relative URL that will work in browsers but not in the backend. Resolve relative to our WebHare install
  howToUpload.baseURL = new URL(howToUpload.baseURL, services.backendConfig.backendURL).href;
  const uploadResult = await uploader.upload(howToUpload);
  return files.map((f, i) => ({
    filename: f.filename,
    token: uploadResult[i].token,
    type: "file",
    ...pick(f, ["fullpath"])
  }));
}
