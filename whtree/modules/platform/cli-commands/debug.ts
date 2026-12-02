// @webhare/cli: Control WebHare bridge connections (ie. javascript processes)

// TODO move/integrate this into `wh debug`, reconsider command names then (and add dashes)

import bridge from "@mod-system/js/internal/whmanager/bridge";
import { formatTable } from "@mod-platform/js/cli/output";
import { type DebugMgrClientLink, DebugMgrClientLinkRequestType } from "@mod-system/js/internal/whmanager/debug";
import { WHMProcessType } from '@mod-system/js/internal/whmanager/whmanager_rpcdefs';
import { spawn, spawnSync } from "node:child_process";
import { CLIRuntimeError, CLISyntaxError, intOption, runCli, type CLIArgumentType } from "@webhare/cli";
import { getInspectorURL, listLocks } from "@mod-platform/js/bridge/tools";
import { devtoolsProxy } from "@mod-platform/js/bridge/devtools-proxy";
import { getCachePathForFile } from "@webhare/tsrun/src/resolvehook";
import { compareProperties, throwError } from "@webhare/std";
import { existsSync } from "node:fs";
import { getExtractedConfig, getFullConfigFile } from "@mod-system/js/internal/configuration";
import type { DebugFlags } from "@webhare/env";
import { loadlib } from "@webhare/harescript";

function parseHostPort(str: string) {
  const matchRes = str.match(/^(([0-9.]+):)?([0-9]+)$/);
  if (!matchRes)
    throw new CLISyntaxError(`Could not parse host/port from ${JSON.stringify(str)}`);

  return { host: matchRes[2] || null, port: parseInt(matchRes[3]) };
}

function threadOption(): CLIArgumentType<string> {
  return {
    parseValue: (arg: string) => {
      if (!/^[0-9]+(\.[0-9]+)?$/.test(arg))
        throw new CLISyntaxError(`Invalid thread format: ${arg}, expected pid or pid.workerid format`);
      return arg;
    }
  };
}

/** Debug flag argument. Validation of unknown flags is done by mutateFlags (so --force keeps working), this type only provides autocompletion */
const debugFlagType: CLIArgumentType<string> = {
  parseValue: (arg: string) => arg,
  autoComplete: (startsWith: string) => getExtractedConfig("debug").flags.map(f => f.name).filter(name => name.startsWith(startsWith)).sort()
};

/** Returns the globally enabled debug flags, as set by `wh debug enable` (and not the flags set in this process eg. through WEBHARE_DEBUG) */
function getEnabledGlobalFlags(): DebugFlags {
  return Object.fromEntries((getFullConfigFile().debugsettings?.tags ?? []).map(tag => [tag, true]));
}

/** Like debugFlagType, but also suggests currently enabled flags (even if they're not documented) */
const enabledDebugFlagType: CLIArgumentType<string> = {
  parseValue: debugFlagType.parseValue,
  autoComplete: (startsWith: string) => {
    const enabled = Object.keys(getEnabledGlobalFlags());
    const known = getExtractedConfig("debug").flags.map(f => f.name);
    return [...new Set([...enabled, ...known])].filter(name => name.startsWith(startsWith)).sort();
  }
};

const argProcess = { name: "<process>", description: "Target process pid", type: intOption() } as const;
const optProcess = { "p,process": { description: "Target process pid", type: intOption() } } as const;
const argThread = { name: "<thread>", description: "Target process with optional workerid in pid[.workerid] format", type: threadOption() } as const;
const forceFlagOption = { "f,force": { description: "Force the change even if flag is unknown or undocumented" } } as const;

async function mutateFlags(processid: string | null, mode: "enable" | "disable" | "clear", flags: string[], force: boolean): Promise<number> {
  let mutation: { enable?: string[]; disable?: string[]; disable_all?: boolean } | null = null;

  const updatedFlags = [];
  if (mode === "clear")
    mutation = { disable_all: true };
  else {
    const extract = getExtractedConfig("debug");
    for (const flag of flags) {
      const found = extract.flags.find(f => f.name === flag);
      if (!found && !force)
        throw new CLISyntaxError(`Unknown debug flag ${JSON.stringify(flag)} (use --force to override this check)`);
      updatedFlags.push(found ?? { name: flag, description: "unknown flag" });
    }
    for (const flag of updatedFlags)
      console.log(`${mode === "enable" ? "Enabling" : "Disabling"} ${flag.name}: ${flag.description}`);
    if (updatedFlags.length)
      (mutation ??= {})[mode === "enable" ? "enable" : "disable"] = updatedFlags.map(f => f.name);
  }
  if (mutation) {
    try {
      if (processid) {
        using link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        await link.activate();
        const result = await link.doRequest({
          type: DebugMgrClientLinkRequestType.toggleDebugFlags,
          processid: processid,
          mode,
          flags,
        });
        console.log(`Now enabled flags: ${Object.entries(result.flags).filter(([_, enabled]) => enabled).map(([flag]) => flag).join(", ")}`);
      } else {
        await loadlib("mod::system/lib/internal/whconfig.whlib").MutateDebugSettings(mutation);
      }
    } catch (e) {
      console.error(`Operation failed: ${(e as Error).message}`);
      return 1;
    }
  }
  return 0;
}

runCli({
  subCommands: {
    "list-processes": {
      description: "List all JavaScript processes known to WebHare",
      flags: {
        "j,json": { description: "Output in JSON format" }
      },
      main: async ({ opts }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        let result;

        try {
          await link.activate();
          result = await link.doRequest({ type: DebugMgrClientLinkRequestType.getProcessList });
        } catch (e) {
          throw new CLIRuntimeError(`Could not connect to debug manager`);
        } finally {
          link.close();
        }

        const list = result.processlist.filter(p => p.type === WHMProcessType.TypeScript);
        if (opts.json)
          console.log(JSON.stringify(list));
        else {
          const showList = list.map(p => ({
            pid: p.pid,
            name: p.name,
            arguments: JSON.parse(p.parameters?.arguments ?? "[]")
          }));
          console.log(formatTable(showList, ["pid", "name", "arguments"]));
        }
      }
    }, "getenvironment": {
      description: "Get process environment",
      arguments: [argProcess],
      main: async ({ args }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();

          const result = await link.doRequest({
            type: DebugMgrClientLinkRequestType.getEnvironment,
            processid: args.process.toString()
          });
          link.close();
          console.log(JSON.stringify(result.env, null, 2));
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          link.close();
        }
      }
    },
    "inspect": {
      description: "Enable inspector and return settings",
      arguments: [argThread],
      main: async ({ args }) => {
        const url = await getInspectorURL(args.thread);
        console.log("Inspector URL: " + url);
        console.log("Locally you should see the session on chrome://inspect/#devices");
      }
    },
    "inspect-in-chrome": {
      description: "Inspect the process in Chrome devtools",
      arguments: [argThread],
      main: async ({ args }) => {
        const url = await getInspectorURL(args.thread);
        const devtoolsurl = `devtools://devtools/bundled/js_app.html?experiments=true&v8only=true&ws=${encodeURIComponent(url.substring(5))}`;
        for (const app of ['/Applications/Google Chrome Canary.app', '/Applications/Google Chrome.app']) {
          if (existsSync(app)) {
            console.log("Opening " + devtoolsurl + " in " + app);
            const subprocess = spawn("/usr/bin/open", ["-a", "/Applications/Google Chrome.app", devtoolsurl], { detached: true, stdio: ['inherit', 'inherit', 'inherit'] });
            subprocess.unref();
            return 0;
          }
        }
        console.error("No suitable browser found (Google Chrome or Chrome Canary required)");
        return 1;
      }
    },
    "devtools-proxy": {
      description: "Start a DevTools proxy for the given process",
      options: {
        bind: { description: "Address to bind the proxy to", default: "127.0.0.1:9229" },
        local: { description: "Local port" }
      },
      arguments: [{ name: "<process>", description: "Process to connect to" }],
      main: async ({ opts, args }) => {

        const parsedBind = parseHostPort(opts.bind);
        const bindHost = parsedBind.host || "127.0.0.1";
        const bindPort = parsedBind.port;

        const parsedLocal = parseHostPort(opts.local || `${bindHost}:${bindPort}`);
        const localHost = parsedLocal.host || "127.0.0.1";
        const localPort = parsedLocal.port;

        await devtoolsProxy({ localHost, localPort, bindHost, bindPort, connectProcess: args.process });
      }
    },
    "getrecentlog": {
      description: "Get the last console log items",
      arguments: [{ name: "<instance>", description: "Instance to connect to" }],
      main: async ({ args }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();

          const result = await link.doRequest({
            type: DebugMgrClientLinkRequestType.getRecentlyLoggedItems,
            processid: args.instance
          });
          link.close();
          for (const item of result.items) {
            const printlen = item.data.length - (item.data[item.data.length - 1] === "\n" ? 1 : 0);
            console.log(item.when, item.location ? `${item.location.filename.split('/').reverse()[0] || "unknown"}:${item.location.line}:${item.location.col}` : "unknown:1:1", `${item.data.substring(0, printlen)}`);
          }
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          link.close();
        }
      }
    },
    "gethmrstate": {
      description: "Get the HMR state",
      arguments: [{ name: "<instance>", description: "Instance to connect to" }],
      main: async ({ args }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();

          const result = await link.doRequest({
            type: DebugMgrClientLinkRequestType.getHMRState,
            processid: args.instance
          });
          link.close();
          console.log(JSON.stringify(result));
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          link.close();
        }
      }
    },
    "getcodecontexts": {
      description: "Get the currently active code contexts",
      arguments: [{ name: "<instance>", description: "Instance to connect to" }],
      main: async ({ args }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();

          const result = await link.doRequest({
            type: DebugMgrClientLinkRequestType.getCodeContexts,
            processid: args.instance
          });
          link.close();
          console.log(JSON.stringify(result, null, 2));
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          link.close();
        }
      }
    },
    "list-workers": {
      description: "Get the currently active workers of an instance",
      arguments: [{ name: "<instance>", description: "Instance to connect to" }],
      main: async ({ args }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();

          const result = await link.doRequest({
            type: DebugMgrClientLinkRequestType.getWorkers,
            processid: args.instance
          });
          link.close();
          console.log(JSON.stringify(result.workers, null, 2));
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          link.close();
        }
      }
    },
    "list-global-ports": {
      description: "Get the currently registered global IPC ports",
      main: async () => {
        const ports = await bridge.getPortList();
        console.log(formatTable(ports));
      }
    },
    "get-compiled-version": {
      description: "Get the compiled version of a script",
      arguments: [{ name: "<scriptpath>", description: "Path to the script" }],
      main: async ({ args }) => {
        console.log(getCachePathForFile(process.env.WEBHARE_TSBUILDCACHE || throwError("No WEBHARE_TSBUILDCACHE environment variable set"), args.scriptpath));
      }
    },
    "get-locks": {
      description: "Get current mutex locks",
      main: async () => {
        console.log(await listLocks());
      }
    },
    "findworker": {
      description: "Find matching workers",
      flags: {
        "j,json": { description: "Output in JSON format" }
      },
      arguments: [{ name: "<instance>", description: "Instance to connect to" }],
      main: async ({ args, opts }) => {
        const link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
        try {
          await link.activate();
          const processlistresponse = (await link.doRequest({ type: DebugMgrClientLinkRequestType.getProcessList }));
          const processes = processlistresponse.processlist.filter(p => p.type === WHMProcessType.TypeScript);

          const processwithworkers = await Promise.all(processes.map(async (p) => {
            try {
              const workerresponse = await link.doRequest({ type: DebugMgrClientLinkRequestType.getWorkers, processid: String(p.pid) + '.0' }, { signal: AbortSignal.timeout(1000) });
              const matchingworkers = workerresponse.workers.filter(w => w.workerid.startsWith(args.instance));//.map(w => w.id).join(", ");
              return { ...p, matchingworkers };
            } catch (e) {
              return { ...p, matchingworkers: [] };
            }
          }));

          const list = processwithworkers.filter(p => p.matchingworkers.length);
          if (opts.json)
            console.log(JSON.stringify(list));
          else {
            if (list.length)
              console.log(formatTable(list.map(l => ({ ...l, matchingworkers: l.matchingworkers.map(w => w.workerid).join(", ") })), ["pid", "name", "processcode", "matchingworkers"]));
            else
              console.log(`No workers found with an id starting with ${JSON.stringify(args.instance)}`);
          }
        } catch (e) {
          console.error(`Error: ${(e as Error).message}`);
          process.exitCode = 1;
          return;
        } finally {
          link.close();
        }
      }
    },
    "list-flags": {
      description: "List available debug flags",
      main: async () => {
        const flags = getExtractedConfig("debug").flags;
        const maxNameLength = Math.max(...flags.map(f => f.name.length), 0);
        for (const flag of flags.toSorted(compareProperties(["name"])))
          console.log(`${flag.name.padEnd(maxNameLength)}  ${flag.description}`);
      }
    },
    "list-enabled-flags": {
      description: "List currently enabled debug flags",
      options: { ...optProcess },
      main: async ({ opts }) => {
        let flags: DebugFlags = getEnabledGlobalFlags();
        if (opts.process) {
          using link = bridge.connect<DebugMgrClientLink>("ts:debugmgr", { global: true });
          try {
            await link.activate();
            //enabling no flags doesn't change anything (nor triggers settings callbacks) but returns the process' current flags
            flags = (await link.doRequest({
              type: DebugMgrClientLinkRequestType.toggleDebugFlags,
              processid: opts.process.toString(),
              mode: "enable",
              flags: [],
            })).flags;
          } catch (e) {
            throw new CLIRuntimeError(`Operation failed: ${(e as Error).message}`);
          }
        }
        for (const flag of Object.keys(flags).filter(f => flags[f]).sort())
          console.log(flag);
      }
    },
    "enable": {
      description: "Enable the specified debug flag",
      flags: forceFlagOption,
      options: { ...optProcess },
      arguments: [{ name: "<flag...>", description: "Flag(s) to enable", type: debugFlagType }],
      main: async ({ opts, args }) => {
        return mutateFlags(opts.process ? opts.process.toString() : null, "enable", args.flag, Boolean(opts.force));
      }
    },
    "disable": {
      description: "Disable the specified debug flag",
      flags: forceFlagOption,
      options: { ...optProcess },
      arguments: [{ name: "<flag...>", description: "Flag(s) to disable", type: enabledDebugFlagType }],
      main: async ({ opts, args }) => {
        return mutateFlags(opts.process ? opts.process.toString() : null, "disable", args.flag, Boolean(opts.force));
      }
    },
    "clear-flags": {
      description: "Clear (disable) all active debug flags",
      options: { ...optProcess },
      main: async ({ opts }) => {
        return mutateFlags(opts.process ? opts.process.toString() : null, "clear", [], false);
      }
    },
    //Stubs for things we'll forward to the HareScript version for now
    "mark": {
      description: "Write a mark with optional text to all primary logfiles",
      arguments: [{ name: "<text>", description: "Text to write" }],
      main: async ({ args }) => {
        return spawnSync("wh", ["harescript-debug", "mark", args.text], { stdio: "inherit" }).status ?? 250;
      }
    },
    "get-secret": {
      description: "Get a secret",
      arguments: [{ name: "<name>", description: "Name of the secret" }],
      main: async ({ args }) => {
        return spawnSync("wh", ["harescript-debug", "getsecret", args.name], { stdio: "inherit" }).status ?? 250;
      }
    },
    "set-secret": {
      description: "Setup one or more test secrets",
      arguments: [
        { name: "<name>", description: "Name of the secret" },
        { name: "<value>", description: "Value of the secret" }
      ],
      main: async ({ args }) => {
        return spawnSync("wh", ["harescript-debug", "setsecret", args.name + "=" + args.value], { stdio: "inherit" }).status ?? 250;
      }
    },
  }
});
