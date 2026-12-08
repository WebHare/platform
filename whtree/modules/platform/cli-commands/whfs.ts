// @webhare/cli: Manage WebHare file system (WHFS)

import { createWHFSExportZip, describeWHFSType, importIntoWHFS, lookupURL, openFileOrFolder, openSite, pruneWHFSImport, storeWHFSExport, type ExportWHFSOptions, type WHFSFile } from '@webhare/whfs';
import { CLIRuntimeError, CLISyntaxError, enumOption, floatOption, intOption, runCli } from "@webhare/cli";
import { countWHFSTypeUsage, describeContentType, getAllContentTypes, getTypeName, listContentTypes, metaTypeCategories, whfsTypeOption, whfsTypeOrMaskOption, type DescribedWHFSType, type ListedWHFSType } from '@mod-platform/js/cli/whfs-types';
import { formatTable } from "@mod-platform/js/cli/output";
import { storeDiskFile } from "@webhare/system-tools";
import type { PlatformDB } from '@mod-platform/generated/db/platform';
import { beginWork, db, runInWork, sql } from '@webhare/whdb';
import { selectFSWHFSPath } from '@webhare/whdb/src/functions';
import { whconstant_whfsid_versions, whconstant_whfsid_whfs_snapshots } from '@mod-system/js/internal/webhareconstants';
import { applyWHFSObjectUpdates, exportWHSFObject } from '@mod-platform/openapi/api/whfs';
import YAML from 'yaml';
import { runFindInstances } from '@mod-platform/js/cli/whfs-find';
import { commonFlags, commonOptions, readArgFile, resolveWHFSPathArgument, resolveWHFSPathArrayArgument } from '@mod-platform/js/cli/cli-tools';
import { loadlib } from '@webhare/harescript';
import { join } from 'path';
import { exportFileAsFetch, WebHareBlob } from '@webhare/services';
import { omit } from '@webhare/std';
import { runCheckTranslations } from '@mod-platform/js/whfs/check-translations';


async function displayUsage(opts: { threshold: number; maxDepth?: number; versionsInSite?: boolean; format: "table" | "json" }) {
  const settings = await db<PlatformDB>()
    .selectFrom("system.fs_settings")
    .select(["fs_instance", sql<string>`(blobdata).id`.as("blobid"), sql<number>`(blobdata).size`.as("blobsize")])
    .where("system.fs_settings.blobdata", "is not", null)
    .execute();
  const instanceIds = new Set(settings.map(_ => _.fs_instance)).values().toArray();

  const instances = await db<PlatformDB>()
    .selectFrom("system.fs_instances")
    .select(["id", "fs_object"])
    .where("id", "in", instanceIds)
    .execute();

  const instToObjMap = new Map(instances.map(_ => [_.id, _.fs_object]));

  type File = {
    id: number;
    parent: number | null;
    name: string;
    whfsPath: string;
    prefix: string | null;
    blobid: string | null;
    blobsize: number | null;
    parentObj: File | null;
    referredSize: number;
    DeduplicatedSize: number;
    totalReferredSize: number;
    totalDeduplicatedSize: number;
  };

  const files: File[] = (await db<PlatformDB>()
    .selectFrom("system.fs_objects")
    .select(["id", "parent", "name", "filelink", "snapshotfor", sql<string>`(data).id`.as("blobid"), sql<number>`(data).size`.as("blobsize")])
    .select(selectFSWHFSPath().as("whfsPath"))
    .orderBy("name")
    .execute()).map(file => ({
      ...file,
      //snapshotfor is used in snapshots folder, filelink in versions folder
      parent: opts.versionsInSite && (file.parent === whconstant_whfsid_versions || file.parent === whconstant_whfsid_whfs_snapshots) ? (file.snapshotfor ?? file.filelink ?? file.parent) : (file.parent ?? 0),
      prefix: null,
      parentObj: null,
      referredSize: 0,
      DeduplicatedSize: 0,
      totalReferredSize: 0,
      totalDeduplicatedSize: 0,
    }));

  const rootFile: File = {
    id: 0,
    parent: null,
    name: "",
    whfsPath: "/",
    prefix: null,
    blobid: null,
    blobsize: null,
    parentObj: null,
    referredSize: 0,
    DeduplicatedSize: 0,
    totalReferredSize: 0,
    totalDeduplicatedSize: 0,
  };
  files.unshift(rootFile);

  const fileMap = new Map(files.map(f => [f.id, f]));
  for (const file of files)
    file.parentObj = file.parent !== null ? (fileMap.get(file.parent) ?? null) : null;

  const childrenMap = Map.groupBy(files, f => f.parent ?? null);
  const seenBlobs = new Set<string>();
  const groupedSettings = Map.groupBy(settings, s => instToObjMap.get(s.fs_instance)!);

  let totalsize = 0;
  let levelList: File[] = childrenMap.get(null) ?? [];
  while (levelList.length) {
    const newLevelList: File[] = [];
    for (const file of levelList) {
      for (const setting of [file, ...(groupedSettings.get(file.id) ?? [])]) {
        if (!setting.blobid || !setting.blobsize)
          continue;
        const seen = seenBlobs.has(setting.blobid);
        seenBlobs.add(setting.blobid);

        file.referredSize += setting.blobsize;
        if (!seen) {
          totalsize += setting.blobsize;
          file.DeduplicatedSize += setting.blobsize;
        }

        let lastIter: File | null = file;
        for (let fileIter: File | null = file; fileIter; fileIter = fileIter.parentObj) {
          fileIter.totalReferredSize += setting.blobsize;
          if (!seen)
            fileIter.totalDeduplicatedSize += setting.blobsize;
          lastIter = fileIter;
        }
        if (lastIter !== rootFile)
          console.log(`Blob ${setting.blobid} of size ${setting.blobsize} referred from ${file.whfsPath} (topmost: ${lastIter?.whfsPath})`);
      }

      const children = childrenMap.get(file.id) ?? [];
      for (const child of children)
        if (!child.whfsPath.startsWith(file.whfsPath))
          child.prefix = `${file.whfsPath} - `;
        else
          child.prefix = file.prefix;

      newLevelList.push(...children);
    }
    levelList = newLevelList;
  }

  const toPrint: {
    whfsPath: string;
    totalDeduplicatedSize: string | number;
    totalReferredSize: string | number;
    duplicates: string | number;
    perc: string | number;
  }[] = [];

  const useStr = opts.format === "table";

  function iterPrint(parent: number | null, level: number) {
    const children = childrenMap.get(parent) ?? [];
    for (const file of children.sort((a, b) => b.totalDeduplicatedSize - a.totalDeduplicatedSize)) {
      const perc = 100 * file.totalDeduplicatedSize / totalsize;
      if (perc > opts.threshold)
        toPrint.push({
          whfsPath: (file.prefix ?? "") + file.whfsPath,
          totalDeduplicatedSize: useStr ? `${(file.totalDeduplicatedSize / 1024 / 1024).toFixed(2)} MB` : file.totalDeduplicatedSize,
          totalReferredSize: useStr ? `${(file.totalReferredSize / 1024 / 1024).toFixed(2)} MB` : file.totalReferredSize,
          duplicates: useStr ? `${((file.totalReferredSize - file.totalDeduplicatedSize) / 1024 / 1024).toFixed(2)} MB` : ((file.totalReferredSize - file.totalDeduplicatedSize)),
          perc: useStr ? perc.toFixed(3) : perc,
        });
      if (!opts.maxDepth || level < opts.maxDepth)
        iterPrint(file.id, level + 1);
    }
  }
  iterPrint(null, 0);

  if (opts.format === "table")
    console.log(formatTable(toPrint));
  else
    console.log(JSON.stringify(toPrint, null, 2));
}

runCli({
  description: '',
  flags: {
    ...commonFlags.json
  },
  subCommands: {
    "get-data": {
      description: "Get a file's data from the WHFS",
      arguments: [{ name: "<path>", description: "File path" }],
      main: async ({ opts, args }) => {
        const target = await resolveWHFSPathArgument(args.path);
        const typeinfo = await describeWHFSType(target.type);
        if (typeinfo.metaType !== "fileType")
          throw new CLIRuntimeError("Not a file");
        if (!typeinfo.hasData)
          throw new CLIRuntimeError("Not a downloadable file");

        const resource = (target as WHFSFile).data?.resource || WebHareBlob.from("");
        if (opts.json)
          process.stdout.write(JSON.stringify({ data: Buffer.from(await resource.arrayBuffer()).toString("base64") }));
        else
          process.stdout.write(Buffer.from(await resource.arrayBuffer()));
      }
    },
    "get-object": {
      arguments: [{ name: "<source>", description: "Path or ID to get" }],
      options: { ...commonOptions.resources },
      main: async ({ opts, args }) => {
        const base = await resolveWHFSPathArgument(args.source);
        const result = await exportWHSFObject(base, "*", opts.resources === "fetch" ? { export: true, exportFile: exportFileAsFetch } : { export: true });
        console.log(opts.json ? JSON.stringify(result, null, 2) : YAML.stringify(result));
      }
    },
    "update-object": {
      arguments: [
        { name: "<target>", description: "Path or ID to update" },
        { name: "<source>", description: "Data to import - path to a file or '-' for stdin" }
      ],
      main: async ({ opts, args }) => {
        const base = await resolveWHFSPathArgument(args.target);
        const importData: Record<string, unknown> = YAML.parse(await (await readArgFile(args.source)).text());

        await runInWork(() => applyWHFSObjectUpdates(base, importData));
        console.log(opts.json ? JSON.stringify({ id: base.id }, null, 2) : `Updated ${base.id}`);
      }
    },
    "export": {
      description: "Export files or folders from WHFS",
      flags: {
        "v,verbose": "Verbose output during export",
        "with-info": "Add a header with the WebHare version, server and export date, and each object's creation and modification date (without it, exporting unchanged objects again gives identical files)",
      },
      options: {
        "link-resources-from": { description: "Additional paths to search for resources (for export)", multiple: true },
        "sub-path": { description: "Only export this path inside the source folder, at the same location as in a full export" },
      },
      arguments: [
        { name: "<source...>", description: "Path or ID to export" },
        { name: "<target>", description: "Target file or folder" },
      ],
      main: async ({ opts, args }) => {
        let lastpath = '';
        const bases = await resolveWHFSPathArrayArgument(args.source);
        if (opts.subPath && bases.length > 1)
          throw new CLISyntaxError("--sub-path can only be used with a single source");
        const options: ExportWHFSOptions = {
          linkResourcesFrom: opts.linkResourcesFrom,
          includeInfo: opts.withInfo,
          subPath: opts.subPath,
          onProgress: (progress: { subPath: string }) => {
            if (opts.verbose) {
              if (lastpath !== progress.subPath)
                console.log(progress.subPath);
              lastpath = progress.subPath;
            }
          }
        };
        if (args.target.endsWith("/")) {
          await storeWHFSExport(args.target, bases, options);
        } else if (args.target.endsWith(".whexport.zip")) {
          const archive = createWHFSExportZip(bases, options);
          await storeDiskFile(args.target, archive, { overwrite: true });
        } else
          throw new CLISyntaxError("Target must be a folder (ending with '/') or a .whexport.zip file");
      }
    },
    "import": {
      description: "Import files and folders from a folder on disk (in the format written by 'wh whfs export') into a WHFS folder. If the source is an exported folder itself (eg. 'out/myfolder' after exporting 'myfolder' to 'out/') its contents are imported into the target folder and its type, properties and instances replace those of the target folder (also without --overwrite), otherwise the source's files and folders are added to the target folder. Nothing is imported if there are errors",
      flags: {
        "v,verbose": "Show each object while importing",
        "dry-run": "Show what would be created, updated and removed, but don't change anything. Links and instance data aren't validated",
        "overwrite": "Overwrite existing files and folders (otherwise they're reported as errors). Instances they have that aren't in the source are kept",
        "prune": "Remove (recycle) what isn't in the source: everything in the target folder if the source is an exported folder itself, otherwise only inside the exported folders the source contains. Not supported for the WHFS root folder",
        "allow-resource-imports": "Allow the import to refer to resources (eg. mod::) on this server",
      },
      options: {
        "sub-path": { description: "Only import (and prune) this path inside the source. Missing folders above it are created as plain folders" },
      },
      arguments: [
        { name: "<source>", description: "Folder on disk to import" },
        { name: "<target>", description: "Path or ID of the WHFS folder to import into" },
      ],
      main: async ({ opts, args }) => {
        const target = await resolveWHFSPathArgument(args.target, { allowRoot: true });
        if (!target.isFolder)
          throw new CLIRuntimeError(`Target '${args.target}' is not a folder`);
        if (opts.prune && !target.id)
          throw new CLISyntaxError("--prune is not supported when importing into the WHFS root folder");

        await using work = opts.dryRun ? null : await beginWork();
        const result = await importIntoWHFS(args.source, target, {
          dryRun: opts.dryRun,
          ifExists: opts.overwrite ? "overwrite" : undefined,
          subPath: opts.subPath,
          allowResourceImports: opts.allowResourceImports,
          onProgress: opts.verbose ? progress => console.error(`Importing ${progress.subPath}`) : undefined
        });

        const hasErrors = result.messages.some(msg => msg.type === "error");
        const actions = [...result.actions];
        if (opts.prune && !hasErrors) //with errors we'll roll back (or would, for a dry run), so there's nothing to prune
          actions.push(...(await pruneWHFSImport(target, result.pruneScope, { dryRun: opts.dryRun })).actions);

        if (work) {
          if (hasErrors)
            await work.rollback();
          else
            await work.commit();
        }

        if (opts.json) {
          console.log(JSON.stringify({ messages: result.messages, actions, imported: Boolean(work) && !hasErrors }, null, 2));
        } else {
          for (const action of actions)
            console.log(`${action.action.padEnd(7)} ${action.subPath || "."}`);
          for (const msg of result.messages)
            console.error(`${msg.type}: ${msg.subPath || "."}: ${msg.message}`);
          if (hasErrors && work)
            console.error("Nothing was imported because of these errors");
        }
        return hasErrors ? 1 : 0;
      }
    },
    "get-output-path": {
      description: "Get the output path for a URL",
      arguments: [{ name: "<url>", description: "URL to resolve" }],
      main: async ({ args, opts }) => {
        const lookupresult = await lookupURL(new URL(args.url));
        if (lookupresult?.site && lookupresult?.folder) {
          const objinfo = await openFileOrFolder(lookupresult.file || lookupresult.folder);
          const siteinfo = await openSite(lookupresult.site);
          const outputpath = await loadlib("mod::system/lib/internal/webserver/config.whlib").getWebserverOutputFolder(siteinfo.outputWeb);
          if (outputpath && objinfo.sitePath) {
            const finalpath = join(outputpath, siteinfo.outputFolder, objinfo.sitePath);
            console.log(opts.json ? JSON.stringify(finalpath) : finalpath);
            return 0;
          }
        }
        if (opts.json)
          console.log(null);
        return 1;
      }
    },
    "list-types": {
      description: "List installed WHFS types (file, folder, widget and instance types)",
      options: {
        "kind": {
          description: "Only show types of this kind (repeatable). 'file' includes pages, uploads and data files, 'instance' types are not a file, folder or widget",
          type: enumOption(metaTypeCategories),
          multiple: true
        },
      },
      flags: {
        "members": "Include the full description of each type (including its members), as shown by describe-type",
        "count": "Include how often each type is used: as type of a file or folder (objects), as instance data on a file or folder (instances) and embedded in other instances, eg. as a widget (embedded)",
      },
      arguments: [{ name: "[masks...]", description: "Only show types whose scoped type or namespace matches one of these masks (eg 'platform:*', '*.richdocument')" }],
      main: async ({ opts, args }) => {
        let types: Array<ListedWHFSType | DescribedWHFSType> = listContentTypes({ masks: args.masks, categories: opts.kind, members: opts.members });
        if (opts.count) {
          const typeIds = new Map(getAllContentTypes().map(type => [getTypeName(type), type.id]));
          const counts = await countWHFSTypeUsage(types.map(type => typeIds.get(type.type)!));
          types = types.map(type => ({ ...type, count: counts.get(typeIds.get(type.type)!) }));
        }
        if (opts.json)
          console.log(JSON.stringify(types, null, 2));
        else //no need to repeat the namespace if it's identical to the scoped type
          process.stdout.write(YAML.stringify(types.map(({ scopedType: _scopedType, ...type }) => type.namespace === type.type ? omit(type, ["namespace"]) : type)));
      }
    },
    "describe-type": {
      description: "Describe a WHFS type, its members and where it's defined, in a format close to a YAML siteprofile type definition",
      arguments: [{ name: "<type>", description: "WHFS type (scoped type, namespace or id)", type: whfsTypeOption }],
      main: ({ opts, args }) => {
        const description = describeContentType(args.type);
        if (opts.json)
          console.log(JSON.stringify(description, null, 2));
        else
          process.stdout.write(YAML.stringify(description));
      }
    },
    "find-instances": {
      shortDescription: "Find files and folders using a WHFS type, optionally filtered by its data",
      description: `Find files and folders using a WHFS type: objects of that type, objects with instance data of that type and objects embedding it (eg. widgets inside rich text). Use --where to filter by the data, eg:

  wh whfs find-instances platform:filetypes.form --where '$.maxsignups > 0' --select maxsignups

The expression receives the instance data as '$' and information about the object (type, id, whfsPath, link, name, isFolder, objectType, siteId, source, embeddedIn) as 'obj'. Reading a member the type doesn't have from '$' is an error. For embedded instances, embeddedIn lists the types and members containing it, outermost first, eg. 'platform:filetypes.richdocument#data/mymodule:mywidget#text' for a widget inside the rich text of another widget. By default objects in the recycle bin and in the versions and drafts storage are ignored.

The type can also be a mask to look for multiple types at once, optionally limited to some kinds of types using --kind. The expression is then evaluated for each type separately, so use '?.' to access members that not all of these types have. Reading a member none of these types have is an error.

Use --count to only count the matches, eg:

  wh whfs find-instances --count 'webhare_testsuite:*' --kind widget --start-folder /webhare-tests/

This shows per type the number of files and folders of that type (objects), with instance data of that type but not of that type themselves (instances), the number of times it's embedded (embedded, eg. a document with three of the same widget counts as 3) and the number of distinct files and folders using it in any of these ways (total).`,
      flags: {
        "all": "Also include objects in the recycle bin, versions and drafts",
        "ids": "Only print the ids of the found objects, one per line",
        "republish": "Schedule the found objects for republishing, and for widgets also the objects referring to them. For a found folder, the files directly inside it are republished, not its subfolders",
        "count": "Only count the found objects, per type",
      },
      options: {
        "where": { description: "JavaScript expression the instance must satisfy. '$' contains the instance data, 'obj' the object info" },
        "select": { description: "Member to show (repeatable), '*' to show all members. With a mask the member needs to exist in only one of the types", multiple: true },
        "start-folder": { description: "Only find objects inside this folder (path or id, repeatable)", multiple: true },
        "kind": {
          description: "Only look for types of this kind (repeatable). 'file' includes pages, uploads and data files, 'instance' types are not a file, folder or widget",
          type: enumOption(metaTypeCategories),
          multiple: true
        },
        ...commonOptions.resources
      },
      arguments: [{ name: "<type>", description: "WHFS type (scoped type, namespace or id), or a mask matching multiple types (eg 'platform:*')", type: whfsTypeOrMaskOption }],
      main: ({ opts, args }) => runFindInstances(args.type, opts)
    },
    "get-preview-link": {
      arguments: [{ name: "<path>", description: "File path" }],
      main: async ({ args, opts }) => {
        const target = await resolveWHFSPathArgument(args.path);
        if (!target.isFile)
          throw new CLIRuntimeError("Target is not a file");

        const link = await target.getPreviewLink();
        if (opts.json)
          console.log(JSON.stringify({ link }));
        else
          console.log(link);
      }
    },
    "check-translations": {
      description: "Report translation groups with more than one member with the same language or with both folders and files (on stderr, exits with an error then), and translation groups that don't do anything",
      flags: {
        "fix": "Split translation groups with both folders and files, and clear the translation groups that don't do anything (on objects without a site language, or on the only object with that group)",
      },
      main: async ({ opts }) => {
        if (!await runCheckTranslations({ fix: opts.fix, json: opts.json }))
          process.exitCode = 1;
      }
    },
    "show-usage": {
      flags: {
        "versions-in-site": "Include versions and snapshots storage in site folders"
      },
      options: {
        threshold: {
          type: floatOption({ start: 0 }),
          description: "Threshold percentage of total (Deduplicated) size to report",
          default: 1
        },
        "max-depth": {
          type: intOption({ start: 1 }),
          description: "Maximum depth to report",
        },
      },
      main: async ({ opts }) => {
        await displayUsage({ ...opts, format: opts.json ? "json" : "table" });
      }
    }
  }
});
