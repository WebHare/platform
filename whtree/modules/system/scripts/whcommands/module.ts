// syntax: <command>
// @webhare/cli: Manage modules

import { CLIRuntimeError, runCli } from "@webhare/cli";
import { loadlib } from "@webhare/harescript";
import { backendConfig, isWebHareRunning, WebHareBlob } from "@webhare/services";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";

type ImportResult = {
  importmodulename: string;
  warnings: string[];
  errors: string[];
};

function isAbsoluteURL(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol !== "" && parsed.protocol !== "file:";
  } catch {
    return false;
  }
}

async function getInstallBlob(pathOrUrl: string): Promise<WebHareBlob> {
  if (isAbsoluteURL(pathOrUrl)) {
    const response = await fetch(pathOrUrl);
    if (!response.ok)
      throw new CLIRuntimeError(`Failed to download from ${pathOrUrl}`);

    return WebHareBlob.from(Buffer.from(await response.arrayBuffer()));
  }

  return WebHareBlob.from(readFileSync(pathOrUrl));
}

function runWh(args: string[]) {
  return spawnSync(`${backendConfig.installationRoot}bin/wh`, args, { stdio: "inherit" }).status ?? 1;
}

async function deleteModule(name: string) {
  await loadlib("mod::system/lib/internal/moduleimexport.whlib").DeleteModule(name);
}

async function installModule(pathOrUrl: string): Promise<void> {
  const toInstall = await getInstallBlob(pathOrUrl);
  const installResult = await loadlib("mod::system/lib/internal/moduleimexport.whlib").ImportModule(toInstall) as ImportResult;

  if (installResult.errors.length > 0)
    throw new CLIRuntimeError("Installation failed:\n" + installResult.errors.join("\n"));

  console.log(`Module '${installResult.importmodulename}' installed`);
  if (installResult.warnings.length > 0)
    console.log("There were warnings:\n" + installResult.warnings.join("\n"));
}

/** Run 'wh apply all'. Activating a module reloads the webserver and assetpack configuration and defines its Consilio catalogs
    in the background. A development install should be complete when 'wh module get' returns.
    A failure is reported but, as in the shell version of 'wh module get', doesn't change the exit code */
function applyAll() {
  const status = runWh(["apply", "all"]);
  if (status !== 0)
    console.error(`wh apply all failed with exit code ${status}`);
}

type ActivateResult = {
  warnings: string[];
};

/** Clone modules from git, install their packages and (if WebHare is running) activate them.
    All modules are cloned and get their packages before the first one is activated, so their poststart scripts
    can use the packages of the other modules fetched in the same command
    @returns Exit code: 1 if a module couldn't be cloned or activated */
async function getModules(cloneURLs: string[], keyFile: string | undefined): Promise<number> {
  const env = { ...process.env };
  if (keyFile) {
    if (!existsSync(keyFile))
      throw new CLIRuntimeError(`Could not find key '${keyFile}'`);
    env.GIT_SSH_COMMAND = `ssh -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no -i ${keyFile}`;
  }

  //Take the last two path components of whatever is thrown at us if it ends in .git
  const parsed = cloneURLs.map(cloneURL => {
    const match = cloneURL.match(/[/:]([^/:]+)\/([^/]+)\.git$/);
    if (!match)
      throw new CLIRuntimeError(`Do not understand URL '${cloneURL}'`);
    //We clone into a lowercase directory, and WebHare names a module after its directory
    return { cloneURL, moduleName: match[2].toLowerCase(), pathName: `${match[1]}/${match[2]}`.toLowerCase() };
  });

  let failed = false;
  const newModules: Array<{ moduleName: string; targetDir: string }> = [];
  for (const { cloneURL, moduleName, pathName } of parsed) {
    const existing = backendConfig.module[moduleName];
    if (existing) {
      console.log(`The module '${moduleName}' already exists in ${existing.root}`);
      continue;
    }

    const targetDir = `${process.env.WEBHARE_GITMODULES || `${backendConfig.dataRoot}installedmodules`}/${pathName}`;
    mkdirSync(dirname(targetDir), { recursive: true });
    const gitResult = spawnSync("git", ["clone", "--recurse-submodules", cloneURL, targetDir], { stdio: "inherit", env });
    if (gitResult.status !== 0) {
      console.error(`Error cloning module, git exited with code ${gitResult.status}`);
      failed = true;
    } else
      newModules.push({ moduleName, targetDir });
  }

  if (!newModules.length)
    return failed ? 1 : 0;

  //Install the modules' packages first, so their poststart scripts can use them.
  //Like the shell version of 'wh module get' we don't fail on fixmodules errors: it fails eg. when WebHare isn't running.
  //If WebHare is running we compile the assetpacks after activation, fixmodules can't find them yet
  const webHareRunning = await isWebHareRunning();
  const moduleNames = newModules.map(_ => _.moduleName);
  console.log(`Fixing ${moduleNames.length === 1 ? "module" : "modules"} ${moduleNames.map(_ => `'${_}'`).join(", ")}`);
  runWh(["fixmodules", ...(webHareRunning ? ["--nocompile"] : []), "--", ...moduleNames]);

  if (webHareRunning) {
    for (const { moduleName, targetDir } of newModules) {
      //Activation starts the module's poststart scripts in the background, it doesn't wait for them
      console.log(`Activating module '${moduleName}'`);
      try {
        const result = await loadlib("mod::system/lib/internal/moduleimexport.whlib").ActivateInstalledModule(moduleName, targetDir) as ActivateResult;
        if (result.warnings.length > 0)
          console.log("There were warnings:\n" + result.warnings.join("\n"));
      } catch (e) {
        console.error(`Error activating module '${moduleName}': ${(e as Error).message}`);
        failed = true;
      }
    }

    //Also after a failed activation: the shell version always applied the configuration
    applyAll();

    //fixmodules ran before the assetpack controller knew the new modules' assetpacks, so compile them now.
    //Compilation errors are reported but, as in fixmodules, don't change the exit code
    for (const { moduleName } of newModules) {
      const status = runWh(["assetpack", "--quiet", "--allow-missing", "compile", `${moduleName}:*`]);
      if (status !== 0)
        console.error(`Compiling the assetpacks of module '${moduleName}' failed with exit code ${status}`);
    }

    //fixmodules --nocompile also skipped its final pass that recompiles failed assetpacks of other modules,
    //which may have been waiting for a package or module we just fetched
    const status = runWh(["assetpack", "--quiet", "compile", "--onlyfailed", "*"]);
    if (status !== 0)
      console.error(`Recompiling failed assetpacks failed with exit code ${status}`);
  }

  return failed ? 1 : 0;
}

runCli({
  description: "Manage modules",
  subCommands: {
    create: {
      hidden: true,
      description: "Deprecated: use wh devkit:createmodule",
      async main() {
        throw new CLIRuntimeError("`wh module create` is no longer supported - use wh devkit:createmodule");
      }
    },
    createwebdesign: {
      hidden: true,
      description: "Deprecated: use wh dev:createwebdesign",
      async main() {
        throw new CLIRuntimeError("`wh module createwebdesign` is no longer supported - use wh dev:createwebdesign");
      }
    },
    get: {
      description: "Fetch a module from git, install its packages and activate it",
      options: {
        "key": { description: "SSH key file to use for cloning" },
      },
      arguments: [
        { name: "<giturls...>", description: "Git URLs of the modules to fetch" },
      ],
      async main({ opts, args }) {
        return await getModules(args.giturls, opts.key);
      }
    },
    install: {
      description: "Install a module",
      arguments: [
        { name: "<path>", description: "Path or URL to a module archive" },
      ],
      async main({ args }) {
        await installModule(args.path);
      }
    },
    rm: {
      aliases: ["del", "delete"],
      description: "Delete a module",
      arguments: [
        { name: "<modulename>", description: "Module to delete" },
      ],
      async main({ args }) {
        await deleteModule(args.modulename);
      }
    }
  }
});
