
import { addConsoleCallback } from "@mod-system/js/internal/whmanager/bridge";
import { intOption, enumOption, floatOption, runCli, CLIRuntimeError, CLISyntaxError, inferRunCliTypes } from "@webhare/cli";
import { CLIConfigError, CLIShowHelp, parse, printHelp, runAutoComplete, type CLIArgumentType, type ParseData } from "@webhare/cli/src/run";
import { parseCommandLine } from "@webhare/cli/src/run-autocomplete";
import { backendConfig } from "@webhare/services";
import { getExtractedConfig } from "@mod-system/js/internal/configuration";
import * as test from "@webhare/test-backend";
import { formatTable } from "@mod-platform/js/cli/output";
import { Money } from "@webhare/std";
import * as child_process from "node:child_process";

const asyncType = {
  parseValue(arg: string, options: { argName: string; command?: string[] }) {
    return Promise.resolve(arg);
  },
  async autoComplete(startsWith: string, options: { argName: string; command?: string[] }) {
    return ["file1.txt", "file2.txt"];
  }
} satisfies CLIArgumentType<string>;

async function testCLIMainParse() {
  test.eq({
    cmd: undefined,
    args: {},
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    options: {},
    arguments: [],
  }, []));

  await parse({
    //@ts-expect-error Mixed case flags are rejected at compile-time
    flags: { "dryRun": "dry run" },
  }, []);
  await parse({
    //@ts-expect-error Mixed case options are rejected at compile-time
    options: { "dryRunOpt": { description: "Dry run opt" } },
  }, []);
  //@ts-expect-error Mixed case options are rejected at compile-time
  await parse({
    arguments: [{ name: "<dryRunOpt>", description: "Dry run opt" }],
  }, ["a"]);

  // After the first argument flags and options are not parsed
  await test.throws(/too many arguments/i, () => parse({
    flags: {
      "v,verbose": { default: false, description: "Show verbose output" },
    },
    options: {
      "with-blabla": { default: "", description: "String param" }
    },
    arguments: [{ name: "<file>", description: "The file to process" }],
    mixedFlags: false,
  }, ["a", "--with-blabla", "b"]));

  // After the first argument flags and options are not parsed when mixedFlags is false
  await test.throws(/too many arguments/i, () => parse({
    flags: {
      "v,verbose": { default: false, description: "Show verbose output" },
    },
    mixedFlags: false,
    options: {
      "with-blabla": { default: "", description: "String param" }
    },
    arguments: [{ name: "<file>", description: "The file to process" }],
  }, ["a", "--with-blabla", "b"]));

  // Flags and options are parsed after the first argument when mixedFlags is true
  test.eq({
    cmd: undefined,
    args: { file: "a" },
    opts: { verbose: false, withBlabla: "b" },
    specifiedOpts: ["withBlabla"],
    globalOpts: { verbose: false, withBlabla: "b" },
    specifiedGlobalOpts: ["withBlabla"],
  }, await parse({
    flags: {
      "v,verbose": { default: false, description: "Show verbose output" },
    },
    options: {
      "with-blabla": { default: "", description: "String param" }
    },
    arguments: [{ name: "<file>", description: "The file to process" }],
  }, ["a", "--with-blabla", "b"]));


  test.eq({
    cmd: undefined,
    args: { file: "a" },
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    arguments: [{ name: "[file]", description: "Optional arg" }],
  }, ["a"]));

  test.eq({
    cmd: undefined,
    args: { arg: "a" },
    opts: { verbose: true, output: "test", num: 3 },
    specifiedOpts: ["verbose", "output", "num"],
    globalOpts: { verbose: true, output: "test", num: 3 },
    specifiedGlobalOpts: ["verbose", "output", "num"],
  }, await parse({
    flags: {
      "v,no-verbose,verbose": { default: true, description: "Show verbose output" },
    },
    options: {
      "output": { default: "", description: "Override output location" },
      "num": { default: 0, description: "Override output location", type: intOption() },
    },
    arguments: [{ name: "[arg]", type: enumOption(["a", "b", "c"]), }],
  }, ["-v", "--output", "test", "--num", "3", "a"]));

  async function testOptionsParse(args: string[]) {
    const res = await parse({
      flags: {
        "v,verbose": { default: false, description: "Show verbose output" },
        "a,all": { default: true, description: "Show all" }
      },
      options: {
      },
      arguments: [],
    }, args);
    return ((res.opts as Record<string, unknown>).verbose ? "v" : "") + ((res.opts as Record<string, unknown>).all ? "a" : "");
  }

  test.eq("a", await testOptionsParse([]));
  test.eq("va", await testOptionsParse(["-va"]));

  test.eq({
    cmd: undefined,
    args: { file: "-b" },
    opts: { a: true, b: false },
    specifiedOpts: ["a"],
    globalOpts: { a: true, b: false },
    specifiedGlobalOpts: ["a"],
  }, await parse({
    flags: {
      "a": { default: false },
      "b": { default: false },
    },
    options: {
    },
    arguments: [{ name: "[file]" }],
  }, ["-a", "--", "-b"]));

  test.eq({
    cmd: undefined,
    args: {},
    opts: { a: "--", b: true, c: false },
    specifiedOpts: ["a", "b"],
    globalOpts: { a: "--", b: true, c: false },
    specifiedGlobalOpts: ["a", "b"],
  }, await parse({
    flags: {
      "b": { default: false },
      "c": { default: false },
    },
    options: {
      "a": { default: "" },
    },
    arguments: [{ name: "[file]" }],
  }, ["-a", "--", "-b"]));

  test.eq({
    cmd: undefined,
    args: { a: "a", c: [], d: "b" },
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    options: {},
    arguments: [{ name: "<a>" }, { name: "[b]" }, { name: "[c...]" }, { name: "<d>" },],
  }, ["a", "b"]));

  test.eq({
    cmd: undefined,
    args: { a: "a", b: "b", c: ["c", "d", "e"], d: "f" },
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    options: {},
    arguments: [{ name: "<a>" }, { name: "[b]" }, { name: "[c...]" }, { name: "<d>" },],
  }, ["a", "b", "c", "d", "e", "f"]));

  test.eq({
    cmd: undefined,
    args: { file: "test1.txt", file2: "test2.txt", file3: ["test3.txt"] },
    opts: { opt: "test.txt" },
    specifiedOpts: ["opt"],
    globalOpts: { opt: "test.txt" },
    specifiedGlobalOpts: ["opt"],
  }, await parse({
    options: { "opt": { type: asyncType } },
    arguments: [{ name: "<file>", type: asyncType }, { name: "[file2]", type: asyncType }, { name: "[file3...]", type: asyncType }],
  }, ["--opt", "test.txt", "test1.txt", "test2.txt", "test3.txt"]));

  await test.throws(/Required argument "c" cannot be placed between optional arguments/, () => parse({
    options: {},
    arguments: [{ name: "<a>" }, { name: "[b]" }, { name: "<c>" }, { name: "[d]" }],
  }, []));

  await test.throws(/Optional argument "c" cannot follow a rest argument/, () => parse({
    options: {},
    arguments: [{ name: "<a>" }, { name: "[b...]" }, { name: "[c]" }],
  }, []));

  await test.throws(/Argument "a" is specified twice/, () => parse({
    options: {},
    arguments: [{ name: "<a>" }, { name: "[a...]" }],
  }, []));
}

async function testCLISubCommandParse() {
  await test.throws(/No subcommand specified/, () => parse({
    options: {},
    subCommands: {
      "cmd": {
        options: {},
        arguments: [],
      },
    }
  }, []));

  //A nested subcommand level without a subcommand must be reported too, not reach a missing main()
  await test.throws(/No subcommand specified/, () => parse({
    options: {},
    subCommands: {
      "group": {
        subCommands: {
          "cmd": {
            options: {},
            arguments: [],
          },
        }
      },
    }
  }, ["group"]));

  test.eq({
    cmd: ["cmd"],
    args: {},
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    options: {},
    subCommands: {
      "cmd": {
        options: {},
        arguments: [],
      },
    }
  }, ["cmd"]));

  test.eq({
    cmd: ["hidden-cmd"],
    args: {},
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    options: {},
    subCommands: {
      "hidden-cmd": {
        hidden: true,
        options: {},
        arguments: [],
      },
    }
  }, ["hidden-cmd"]));

  // Aliases resolve to the real subcommand name
  const aliasData = {
    subCommands: {
      "bump-hsts": {
        aliases: ["bumphsts"],
        flags: { a: { default: false } },
        arguments: [{ name: "<f1>" }],
      },
      "other": {},
    }
  } as const;
  test.eq({
    cmd: ["bump-hsts"],
    args: { f1: "x" },
    opts: { a: true },
    specifiedOpts: ["a"],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse(aliasData, ["bumphsts", "-a", "x"]));
  test.eq({
    cmd: ["bump-hsts"],
    args: { f1: "x" },
    opts: { a: false },
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse(aliasData, ["bump-hsts", "x"]));
  await test.throws(/Unknown subcommand: "bumphst", did you mean "bump-hsts"/, () => parse(aliasData, ["bumphst", "x"]));
  // Only the subcommand is resolved as an alias, not arguments that happen to match one
  test.eq({ f1: "bumphsts" }, (await parse(aliasData, ["bumphsts", "bumphsts"])).args);

  // An alias may not clash with another subcommand's name or alias
  await test.throws(/Subcommand alias 'other' is used more than once, or clashes/, () => parse({ subCommands: { "bump-hsts": { aliases: ["other"] }, "other": {} } }, ["other"]));
  await test.throws(/Subcommand alias 'old' is used more than once, or clashes/, () => parse({ subCommands: { a: { aliases: ["old"] }, b: { deprecatedAliases: ["old"] } } }, ["a"]));
  await test.throws(/Subcommand alias 'old' is used more than once, or clashes/, () => parse({ subCommands: { a: { aliases: ["old", "old"] } } }, ["a"]));

  // Deprecated aliases also resolve to the real subcommand name, but warn
  {
    let output = "";
    using ref = addConsoleCallback((data) => output += data);
    void ref;

    const deprecatedAliasData = {
      subCommands: {
        sub: {
          subCommands: {
            compile: {
              deprecatedAliases: ["recompile"],
              arguments: [{ name: "<f1>" }],
            },
          }
        }
      }
    } as const;
    test.eq({
      cmd: ["sub", "compile"],
      args: { f1: "x" },
      opts: {},
      specifiedOpts: [],
      globalOpts: {},
      specifiedGlobalOpts: [],
    }, await parse(deprecatedAliasData, ["sub", "recompile", "x"]));
    test.eq(`Warning: subcommand 'sub recompile' is deprecated, use 'sub compile' instead\n`, output);

    output = "";
    await parse(deprecatedAliasData, ["sub", "compile", "x"]);
    test.eq("", output);

    // The warning includes the command name, if set
    output = "";
    await parse({ ...deprecatedAliasData, name: "wh tool" }, ["sub", "recompile", "x"]);
    test.eq(`Warning: subcommand 'wh tool sub recompile' is deprecated, use 'wh tool sub compile' instead\n`, output);
  }

  test.eq({
    cmd: ["cmd"],
    args: { f1: "a", f2: "b" },
    opts: { v: true, a: true },
    specifiedOpts: ["v", "a"],
    globalOpts: { v: true },
    specifiedGlobalOpts: ["v"],
  }, await parse({
    flags: { "v": { default: false } },
    subCommands: {
      "cmd": {
        flags: { a: { default: false } },
        arguments: [{ name: "<f1>" }, { name: "<f2>" }],
      },
      "cmd2": {
        flags: { b: { default: false } },
        arguments: [{ name: "<f3>" }],
      },
    }
  }, ["-v", "cmd", "-a", "a", "b"]));

  test.eq({
    cmd: undefined,
    args: {},
    opts: {},
    specifiedOpts: [],
    globalOpts: {},
    specifiedGlobalOpts: [],
  }, await parse({
    name: "test",
    description: "Test command",
    options: {},
    arguments: [],
    main() { }
  }, []));

  await test.throws(/Illegal value "d" specified for argument "f1"/, () => parse({
    arguments: [{ name: "<f1>", type: enumOption(["a", "b", "c"]) }]
  }, ["d"]));

  test.eq({
    cmd: undefined,
    args: {},
    opts: { a: [], b: ["a"], c: [], d: [3] },
    specifiedOpts: [],
    globalOpts: { a: [], b: ["a"], c: [], d: [3] },
    specifiedGlobalOpts: [],
  }, await parse({
    options: {
      a: { multiple: true },
      b: { default: ["a"], multiple: true },
      c: { multiple: true, type: intOption() },
      d: { default: [3], multiple: true, type: intOption() },
    },
    flags: {},
  }, []));

  test.eq({
    cmd: undefined,
    args: {},
    opts: { a: ["1", "2"], b: ["1", "2"], c: [1, 2], d: [1, 2] },
    specifiedOpts: ["a", "b", "c", "d"],
    globalOpts: { a: ["1", "2"], b: ["1", "2"], c: [1, 2], d: [1, 2] },
    specifiedGlobalOpts: ["a", "b", "c", "d"],
  }, await parse({
    options: {
      a: { multiple: true },
      b: { default: ["a"], multiple: true },
      c: { multiple: true, type: intOption() },
      d: { default: [3], multiple: true, type: intOption() },
    },
    flags: {},
  }, ["-a", "1", "-a", "2", "-b", "1", "-b", "2", "-c", "1", "-c", "2", "-d", "1", "-d", "2"]));

  test.eq({
    cmd: undefined,
    args: {},
    opts: { aa: ["1", "2"], bb: ["1", "2"], cc: [1, 2], dd: [1, 2] },
    specifiedOpts: ["aa", "bb", "cc", "dd"],
    globalOpts: { aa: ["1", "2"], bb: ["1", "2"], cc: [1, 2], dd: [1, 2] },
    specifiedGlobalOpts: ["aa", "bb", "cc", "dd"],
  }, await parse({
    options: {
      aa: { multiple: true },
      bb: { default: ["a"], multiple: true },
      cc: { multiple: true, type: intOption() },
      dd: { default: [3], multiple: true, type: intOption() },
    },
    flags: {},
  }, ["--aa", "1", "--aa", "2", "--bb", "1", "--bb", "2", "--cc", "1", "--cc", "2", "--dd", "1", "--dd", "2"]));

}

async function testCLISubSubCommandParse() {
  test.eq({
    cmd: ["cmd1", "cmd1-2"],
    args: { f1: "a", f2: "b" },
    opts: { v: true, a: true, b: false },
    specifiedOpts: ["v", "a"],
    globalOpts: { v: true },
    specifiedGlobalOpts: ["v"],
  }, await parse({
    flags: { "v": { default: false } },
    subCommands: {
      "cmd1": {
        flags: { a: { default: false } },
        subCommands: {
          "cmd1-1": {
          },
          "cmd1-2": {
            arguments: [{ name: "<f1>" }, { name: "<f2>" }],
            flags: { b: { default: false } },
          }
        }
      },
      "cmd2": {
        flags: { b: { default: false } },
        arguments: [{ name: "<f3>" }],
      },
    }
  }, ["-v", "cmd1", "cmd1-2", "-a", "a", "b"]));
}



function dontRun(a: () => void | Promise<void>) {
  void a;
}

async function testCLITypes() {
  dontRun(async () => {
    {
      const res = await parse({
        flags: {
          "v,verbose": { default: false },
          "all": { default: false },
        },
        options: {
          "a": { default: 0, type: intOption({ start: 0, end: 10 }) },
          "b": { default: "a", type: enumOption(["a", "b", "c"]) },
          "d": { default: "aa" },
          "e": { type: intOption({ start: 0, end: 10 }) },
        },
        arguments: [{ name: "<f1>", type: enumOption(["x"]) }, { name: "[f2]" }, { name: "[f3...]" }],
      }, []);
      void res;

      test.typeAssert<test.Equals<{
        cmd?: undefined;
        args: {
          f1: "x";
          f2?: string;
          f3: string[];
        };
        opts: {
          a: number;
          b: "a" | "b" | "c";
          d: string;
          e?: number;
          verbose: boolean;
          all: boolean;
        };
        specifiedOpts: Array<"a" | "b" | "d" | "e" | "verbose" | "all">;
        globalOpts: {
          a: number;
          b: "a" | "b" | "c";
          d: string;
          e?: number;
          verbose: boolean;
          all: boolean;
        };
        specifiedGlobalOpts: Array<"a" | "b" | "d" | "e" | "verbose" | "all">;
      }, typeof res>>();
    }
    {
      const res = await parse({
        options: {},
        flags: {},
        arguments: [{ name: "[f2]" }],
      }, []);
      void res;

      test.typeAssert<test.Equals<{
        cmd?: undefined;
        args: {
          f2?: string;
        };
        opts: object;
        specifiedOpts: never[];
        globalOpts: object;
        specifiedGlobalOpts: never[];
      }, typeof res>>();
    }

    {
      const res = await parse({
        options: {},
        subCommands: {
          "cmd": {
            flags: { a: { default: false } },
            arguments: [{ name: "<f1>" }],
          },
          "cmd2": {
            flags: { b: { default: false } },
            options: { s: {}, m: { multiple: true, description: "16" } },
            arguments: [{ name: "<f2>", type: enumOption(["y"]) }],
          },
          "cmd3": {
            options: {},
            arguments: [],
          },
        }
      }, ["-v", "cmd", "-a"]);
      void res;

      test.typeAssert<test.Equals<{
        cmd: ["cmd"];
        args: { f1: string };
        opts: { a: boolean };
        specifiedOpts: Array<"a">;
        globalOpts: object;
        specifiedGlobalOpts: never[];
      } | {
        cmd: ["cmd2"];
        args: { f2: "y" };
        opts: { b: boolean; s?: string; m: string[] };
        specifiedOpts: Array<"b" | "s" | "m">;
        globalOpts: object;
        specifiedGlobalOpts: never[];
      } | {
        cmd: ["cmd3"];
        args: object;
        opts: object;
        specifiedOpts: never[];
        globalOpts: object;
        specifiedGlobalOpts: never[];
      }, typeof res>>();
    }

    {
      const res = await parse({
        flags: { a: "description-a" },
        options: { b: "description-b" },
        subCommands: {
          "cmd": {
            flags: { c: "description-c" },
            options: { d: "description-d" },
          },
        }
      }, ["-v", "cmd", "-a"]);
      void res;

      test.typeAssert<test.Equals<{
        cmd: ["cmd"];
        args: object;
        opts: { a: boolean; c: boolean; b?: string; d?: string };
        specifiedOpts: Array<"a" | "b" | "c" | "d">;
        globalOpts: { a: boolean; b?: string };
        specifiedGlobalOpts: Array<"a" | "b">;
      }, typeof res>>();
    }

    {
      const res = await parse({
        options: {
          a: { multiple: true },
          b: { default: ["a"], multiple: true },
          c: { default: 3, type: intOption() },
          d: { default: [3], multiple: true, type: intOption() },
        }
      }, []);
      void res;

      test.typeAssert<test.Equals<{
        cmd?: undefined;
        args: object;
        opts: { a: string[]; b: string[]; c: number; d: number[] };
        specifiedOpts: Array<"a" | "b" | "c" | "d">;
        globalOpts: { a: string[]; b: string[]; c: number; d: number[] };
        specifiedGlobalOpts: Array<"a" | "b" | "c" | "d">;
      }, typeof res>>();
    }

    await parse({
      // @ts-expect-error default has the wrong type
      options: { a: { type: intOption({ start: 0, end: 10 }), default: "a" } },
    }, []);

    await parse({
      options: {
        a: {
          // @ts-expect-error default has the wrong type
          default: true,
        },
        c: {
          // @ts-expect-error default has the wrong type
          default: "a",
          multiple: true,
        },
        d: {
          // @ts-expect-error default has the wrong type
          default: 3,
          type: intOption(),
          multiple: true,
        },
      }, flags: {
        b: {
          // @ts-expect-error default has the wrong type
          default: "a",
        },
      }
    }, []);

    {
      const res = await parse({
        flags: {
          "f-f": "",
        },
        options: {
          "o-o": "",
        },
        arguments: [{ name: "<a-a>" }, { name: "[b-b]" }, { name: "[c-c...]" }],
      }, []);
      void res;

      test.typeAssert<test.Equals<{
        args: {
          aA: string;
          cC: string[];
          bB?: string | undefined;
        };
        opts: {
          oO?: string | undefined;
          fF: boolean;
        };
        specifiedOpts: ("fF" | "oO")[];
        cmd?: undefined;
        globalOpts: {
          oO?: string | undefined;
          fF: boolean;
        };
        specifiedGlobalOpts: ("fF" | "oO")[];
      }, typeof res>>();
    }
  });
}

async function waitRunDone<T extends { onDone?: () => void }>(r: T): Promise<{ data: T; output: string }> {
  let output = "";
  using ref = addConsoleCallback((data) => output += data);
  void ref;
  await new Promise<void>((resolve) => {
    r.onDone = resolve;
  });
  return { data: r, output };
}

async function testCLIRun() {
  {
    let executed = false;
    const res = runCli({
      name: "test",
      description: "Test command",
      flags: {},
      options: {},
      arguments: [],
      async main(data) {
        executed = true;
        test.typeAssert<test.Equals<{ args: object; opts: object; specifiedOpts: never[]; cmd?: undefined }, typeof data>>();
        test.eq({ args: {}, opts: {}, specifiedOpts: [], cmd: undefined }, data);
        test.typeAssert<test.Equals<{ onDone?: () => void; global: Promise<{ globalOpts: object; specifiedGlobalOpts: never[] }> }, typeof res>>();
        test.eqPartial({ globalOpts: {}, specifiedGlobalOpts: [] }, await res.global);
      }
    }, { argv: [] });
    await waitRunDone(res);
    test.assert(executed);
  }
  {
    let executed = false;
    const res = runCli({
      name: "test",
      description: "Test command",
      flags: { "v,verbose": { default: false } },
      subCommands: {
        c: {
          description: "Command c",
          shortDescription: "c",
          flags: { a: {} },
          options: { s: {} },
          arguments: [{ name: "<f1>" }],
          async main(data) {
            executed = true;
            test.typeAssert<test.Equals<{ args: { f1: string }; opts: { verbose: boolean; a: boolean; s?: string }; specifiedOpts: Array<"a" | "s" | "verbose">; cmd: ["c"] }, typeof data>>();
            test.eq({ args: { f1: "a" }, opts: { a: true, verbose: false }, specifiedOpts: ["a"], cmd: ["c"] }, data);
            test.typeAssert<test.Equals<{ onDone?: () => void; global: Promise<{ globalOpts: { verbose: boolean }; specifiedGlobalOpts: Array<"verbose"> }> }, typeof res>>();
            test.eqPartial({ globalOpts: { verbose: false }, specifiedGlobalOpts: [] }, await res.global);
          }
        }
      }
    }, { argv: ["c", "-a", "a"] });
    await waitRunDone(res);
    test.assert(executed);
  }
  {
    let executed = false;
    const res = runCli({
      name: "test",
      description: "Test command",
      flags: {
        "f-f": "",
      },
      options: {
        "o-o": "",
      },
      arguments: [{ name: "<a-a>" }, { name: "[b-b]" }, { name: "[c-c...]" }],
      async main(data) {
        executed = true;
        test.typeAssert<test.Equals<{ args: { aA: string; bB?: string; cC: string[] }; opts: { fF: boolean; oO?: string }; specifiedOpts: ("fF" | "oO")[]; cmd?: undefined }, typeof data>>();
        test.eq({ args: { aA: "a", bB: "b", cC: ["c1", "c2"] }, opts: { fF: true, oO: "o" }, specifiedOpts: ["fF", "oO"], cmd: undefined }, data);
        test.typeAssert<test.Equals<{ onDone?: () => void; global: Promise<{ globalOpts: { fF: boolean; oO?: string }; specifiedGlobalOpts: ("fF" | "oO")[] }> }, typeof res>>();
        test.eqPartial({ globalOpts: { fF: true, oO: "o" }, specifiedGlobalOpts: ["fF", "oO"] }, await res.global);
      }
    }, { argv: ["--f-f", "--o-o", "o", "a", "b", "c1", "c2"] });
    await waitRunDone(res);
    test.assert(executed);
  }

  // STORY: show help with --help
  {
    const { output } = await waitRunDone(runCli({
      options: { a: "option-a", b: { description: "option-b" } },
      flags: { v: "flag-v", w: { description: "flag-w" } },
      main() { }
    }, { argv: ["--help"] }));

    test.eq(0, process.exitCode ?? 0);

    test.eq(`Options:
  -a                    option-a
  -b                    option-b
  -v                    flag-v
  -w                    flag-w
`, output);
  }

  // STORY: test syntax error parsing
  {
    const { output } = await waitRunDone(runCli({
      options: { a: "option-a", b: { description: "option-b" } },
      flags: { v: "flag-v", w: { description: "flag-w" } },
      main() { }
    }, { argv: ["--wrong"] }));

    test.eq(1, process.exitCode);
    process.exitCode = undefined as number | undefined;

    test.eq(`Error: Unknown option: "wrong"

Options:
  -a                    option-a
  -b                    option-b
  -v                    flag-v
  -w                    flag-w
`, output);
  }

  // STORY: test CLIRuntimeError handling
  // TODO: intercept console.log and check for output
  test.eq(0, process.exitCode ?? 0);
  {
    const { output } = await waitRunDone(runCli({
      options: { a: "option-a", b: { description: "option-b" } },
      flags: { v: "flag-v", w: { description: "flag-w" } },
      main() { throw new CLIRuntimeError("Test error", { showHelp: true }); }
    }));

    test.eq(1, process.exitCode);
    test.eq(`Error: Test error

Options:
  -a                    option-a
  -b                    option-b
  -v                    flag-v
  -w                    flag-w
`, output);
  }
  await waitRunDone(runCli({
    main() { throw new CLIRuntimeError("Test error", { exitCode: 2 }); }
  }));
  test.eq(2, process.exitCode);
  await waitRunDone(runCli({
    main() { throw new CLIRuntimeError("", {}); }
  }));
  test.eq(2, process.exitCode);
  process.exitCode = undefined as number | undefined;

  // STORY: CLISyntaxError and CLIShowHelp thrown from main() show the help (like they do when thrown while parsing)
  {
    const { output } = await waitRunDone(runCli({
      options: { a: "option-a" },
      main() { throw new CLISyntaxError("Syntax error from main"); }
    }));

    test.eq(1, process.exitCode);
    test.eq(`Error: Syntax error from main

Options:
  -a                    option-a
`, output);
    process.exitCode = undefined as number | undefined;
  }
  {
    const { output } = await waitRunDone(runCli({
      options: { a: "option-a" },
      main() { throw new CLIShowHelp(""); }
    }));

    test.eq(0, process.exitCode ?? 0); //like CLIShowHelp thrown while parsing, showing the help isn't an error
    test.eq(`Options:
  -a                    option-a
`, output);
    process.exitCode = undefined as number | undefined;
  }
  {
    // the help for the subcommand that threw is shown
    const { output } = await waitRunDone(runCli({
      subCommands: {
        sub: {
          description: "Subcommand",
          options: { a: "option-a" },
          main() { throw new CLISyntaxError("Syntax error from sub"); }
        }
      }
    }, { argv: ["sub"] }));

    test.eq(1, process.exitCode);
    test.assert(output.startsWith("Error: Syntax error from sub\n"), output);
    test.assert(output.includes("-a"), output);
    process.exitCode = undefined as number | undefined;
  }
  {
    // an error with an explicit command overrides the command that was being run
    const { output } = await waitRunDone(runCli({
      subCommands: {
        a: {
          description: "Subcommand a",
          main() { throw new CLISyntaxError("Syntax error for b", ["b"]); }
        },
        b: {
          description: "Subcommand b",
          options: { "b-option": "option-b" },
          main() { }
        }
      }
    }, { argv: ["a"] }));

    test.eq(1, process.exitCode);
    test.assert(output.startsWith("Error: Syntax error for b\n"), output);
    test.assert(output.includes("Subcommand: b"), output);
    test.assert(output.includes("b-option"), output);
    test.assert(!output.includes("Subcommand: a"), output);
    process.exitCode = undefined as number | undefined;
  }
  {
    // other CLIErrors (eg. a bug in the command definition) aren't treated as syntax errors but rethrown as unhandled rejections
    const rejections: unknown[] = [];
    const originalListeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (reason, promise) => {
      if (reason instanceof CLIConfigError)
        rejections.push(reason);
      else //not ours, leave it to the original handlers
        for (const listener of originalListeners)
          listener(reason, promise);
    });
    try {
      const { output } = await waitRunDone(runCli({
        main() { throw new CLIConfigError("Config error from main"); }
      }));
      await test.sleep(10); //give node the chance to report the rejection
      test.eq("", output);
      test.eq(1, rejections.length);
      test.eq("Config error from main", (rejections[0] as Error).message);
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of originalListeners)
        process.on("unhandledRejection", listener);
    }
    test.eq(0, process.exitCode ?? 0);
  }

  dontRun(async () => {
    // Test if main() without arguments, options and flags is handled correctly by the type system
    runCli({
      subCommands: {
        test: {
          flags: { a: "x" },
          main({ opts, args }) {
            opts satisfies object;
            args satisfies object;
          }
        },
        test2: {
          main({ opts, args }) {
            opts satisfies object;
            args satisfies object;
          }
        }
      }
    });

    // Infer types of main functions, store in a variable and check if parse & run accept the type
    const inferred = inferRunCliTypes({
      subCommands: {
        test: {
          flags: { a: "x" },
          options: { b: { type: enumOption(["a", "b"]) } },
          main({ opts, args }) {
            opts satisfies { a: boolean };
            args satisfies object;
          }
        },
        test2: {
          main({ opts, args }) {
            opts satisfies object;
            args satisfies object;
          }
        }
      }
    });

    test.typeAssert<test.Equals<
      typeof inferred.subCommands.test.main,
      (data: { opts: { a: boolean; b?: "a" | "b" }; args: object; specifiedOpts: ("a" | "b")[]; cmd: ["test"] }) => void>>();
    test.typeAssert<test.Equals<
      typeof inferred.subCommands.test2.main,
      (data: { opts: object; args: object; specifiedOpts: never[]; cmd: ["test2"] }) => void>>();

    await parse(inferred, ["test"]);
    runCli(inferred);
  });
}

async function testCLIOptionTypes() {
  test.throws(/s/, () => intOption().parseValue("s", { argName: "a" }));
  test.throws(/1.0/, () => intOption().parseValue("1.0", { argName: "a" }));
  test.throws(/11132143423432434343/, () => intOption().parseValue("11132143423432434343", { argName: "a" }));
  test.throws(/-11132143423432434343/, () => intOption().parseValue("-11132143423432434343", { argName: "a" }));
  test.eq(3, intOption().parseValue("3", { argName: "a" }));
  test.eq(-3, intOption().parseValue("-3", { argName: "a" }));
  test.throws(/0/, () => intOption({ start: 1 }).parseValue("0", { argName: "a" }));
  test.throws(/4/, () => intOption({ start: 1, end: 3 }).parseValue("4", { argName: "a" }));

  test.throws(/s/, () => floatOption().parseValue("s", { argName: "a" }));
  test.eq(1.01, floatOption().parseValue("1.01", { argName: "a" }));
  test.eq(11132143423432434000, floatOption().parseValue("11132143423432434343", { argName: "a" }));
  test.eq(3, floatOption().parseValue("3", { argName: "a" }));
  test.throws(/0/, () => floatOption({ start: 1 }).parseValue("0", { argName: "a" }));
  test.throws(/4/, () => floatOption({ start: 1, end: 3 }).parseValue("4", { argName: "a" }));

  test.throws(/s/, () => enumOption(["a", "b"]).parseValue("s", { argName: "a" }));
  test.eq("a", enumOption(["a", "b"]).parseValue("a", { argName: "a" }));
  test.eq(/off/, enumOption(["on", "off"]).parseValue("off", { argName: "a" })); // want a did you mean?
}

async function testCLIAutoCompletion() {
  // STORY: test auto completion

  const mockData: ParseData = {
    name: "testcli",
    description: "Test CLI",
    flags: {
      "verbose,v": {
        description: "Enable verbose mode",
        default: false,
      },
    },
    options: {
      "output,o": {
        description: "Output file",
        type: {
          parseValue: (arg: string) => arg,
          autoComplete: (arg: string) => ["file1.txt", "file2.txt"],
        },
      },
      "1by1": {
        description: "Parameter revealing one-by-one",
        type: {
          parseValue: (arg: string) => arg,
          autoComplete: (arg: string) => ["123456789".substring(0, arg.length + 1) + "*"],
        },
      }
    },
    subCommands: {
      "check": {
        description: "Check stuff",
        arguments: [
          {
            name: "<stuff...>",
            description: "Stuff to check",
            type: {
              parseValue: (arg: string) => arg,
              autoComplete: (arg: string) => arg.startsWith("sub:") ? ["sub:123", "sub:456"] : ["sub:*"],
            },
          }
        ],
        async main({ args: { stuff } }: { args: { stuff: string[] } }) { //TODO shouldn't args.assetpacks be inferred? wh assetpack seems to do it in practice
          stuff satisfies string[];
        }
      },
      "convert": {
        description: "Convert files",
        options: {
          "format,f": {
            description: "Output format",
            type: enumOption(["json", "xml"]),
          },
        },
        arguments: [
          {
            name: "<source>",
            description: "Source file",
            type: {
              parseValue: (arg: string) => arg,
              autoComplete: (arg: string) => ["source1.txt", "source2.txt"],
            },
          },
          {
            name: "[destination]",
            description: "Destination file",
            type: {
              parseValue: (arg: string) => arg,
              autoComplete: (arg: string, opts: { cwd: string }) => opts.cwd === "/" ? ["dest1.txt", "dest2.txt"] : ["dest3.txt", "dest4.txt"]
            },
          },
        ],
      },
      "subcmd": {
        description: "Subcommand with subcommands",
        options: {
          "subopt": "an sub option",
        },
        subCommands: {
          "sub1": {
            description: "Subcommand 1",
            options: {
              "subopt1": "an sub option",
            },
            arguments: [
              {
                name: "<subarg>",
                description: "Subcommand argument",
                type: {
                  parseValue: (arg: string) => arg,
                  autoComplete: (arg: string) => ["subarg1", "subarg2"],
                },
              }
            ],
            main() { }
          },
          "sub2": {
            description: "Subcommand 2",
            main() { }
          },
        }
      }
    },
  };

  const cwd = "/";

  // Autocomplete options
  test.eq(["--1by1\n", "--output\n", "--verbose\n", "-o\n", "-v\n"], await runAutoComplete(mockData, ["-"], { cwd }));
  test.eq(["--output\n"], await runAutoComplete(mockData, ["--o"], { cwd }));
  test.eq(["-o\n"], await runAutoComplete(mockData, ["-o"], { cwd }));
  test.eq(["--output=file1.txt\n", "--output=file2.txt\n"], await runAutoComplete(mockData, ["--output="], { cwd }));
  test.eq(["--output=file1.txt\n", "--output=file2.txt\n"], await runAutoComplete(mockData, ["--output=f"], { cwd }));
  test.eq(["--output=file1.txt\n", "--output=file2.txt\n"], await runAutoComplete(mockData, ["--output=file"], { cwd }));

  // Autocomplete partial options
  test.eq(["--1by1=1234"], await runAutoComplete(mockData, ["--1by1=123"], { cwd }));
  test.eq(["--1by1=12345"], await runAutoComplete(mockData, ["--1by1=1234"], { cwd }));

  // Autocomplete subcommands
  test.eq(["check\n", "convert\n", "subcmd\n"], await runAutoComplete(mockData, [""], { cwd }));
  test.eq(["convert\n"], await runAutoComplete(mockData, ["con"], { cwd }));
  test.eq(["convert\n"], await runAutoComplete(mockData, ["convert"], { cwd }));
  test.eq(["subcmd\n"], await runAutoComplete(mockData, ["s"], { cwd }));
  test.eq(["sub1\n", "sub2\n"], await runAutoComplete(mockData, ["subcmd", ""], { cwd }));

  const hiddenCommandData: ParseData = {
    subCommands: {
      hidden: {
        hidden: true,
        description: "Hidden command",
      },
      visible: {
        description: "Visible command",
      },
    },
  };

  test.eq(["visible\n"], await runAutoComplete(hiddenCommandData, [""], { cwd }));
  test.eq([], await runAutoComplete(hiddenCommandData, ["h"], { cwd }));

  const aliasCommandData: ParseData = {
    subCommands: {
      "bump-hsts": {
        aliases: ["bumphsts"],
        description: "Bump HSTS",
        arguments: [{ name: "<file>", type: { parseValue: (arg: string) => arg, autoComplete: () => ["file1"] } }],
      },
    },
  };

  test.eq(["bump-hsts\n"], await runAutoComplete(aliasCommandData, ["bump"], { cwd }));
  test.eq([], await runAutoComplete(aliasCommandData, ["bumph"], { cwd }));
  test.eq(["file1\n"], await runAutoComplete(aliasCommandData, ["bumphsts", "f"], { cwd }));

  // Autocomplete subcommand options
  test.eq(["--1by1\n", "--format\n", "--output\n", "--verbose\n", "-f\n", "-o\n", "-v\n"], await runAutoComplete(mockData, ["convert", "-"], { cwd }));
  test.eq(["--1by1\n", "--format\n", "--output\n", "--verbose\n"], await runAutoComplete(mockData, ["convert", "--"], { cwd }));
  test.eq(["--format\n"], await runAutoComplete(mockData, ["convert", "--f"], { cwd }));
  test.eq(["-f\n"], await runAutoComplete(mockData, ["convert", "-f"], { cwd }));
  test.eq(["--format=json\n", "--format=xml\n"], await runAutoComplete(mockData, ["convert", "--format="], { cwd }));
  test.eq(["--format=json\n"], await runAutoComplete(mockData, ["convert", "--format=j"], { cwd }));
  test.eq(["--subopt\n", "--subopt1\n"], await runAutoComplete(mockData, ["subcmd", "sub1", "--su"], { cwd }));

  //Lists
  test.eq(["sub:"], await runAutoComplete(mockData, ["check", "sub:123", "sub"], { cwd }));
  test.eq(["sub:123\n", "sub:456\n"], await runAutoComplete(mockData, ["check", "sub:123", "sub:"], { cwd }));

  // Autocomplete arguments
  test.eq(["source1.txt\n", "source2.txt\n"], await runAutoComplete(mockData, ["convert", "source"], { cwd }));
  test.eq(["dest1.txt\n", "dest2.txt\n"], await runAutoComplete(mockData, ["convert", "source1.txt", "dest"], { cwd }));
  test.eq(["dest3.txt\n", "dest4.txt\n"], await runAutoComplete(mockData, ["convert", "source1.txt", "dest"], { cwd: "/other/" }));
  test.eq(["subarg1\n", "subarg2\n"], await runAutoComplete(mockData, ["subcmd", "sub1", ""], { cwd: "/other/" }));

  // Handle unknown options
  test.eq([] as string[], await runAutoComplete(mockData, ["--unknown"], { cwd }));
  test.eq([], await runAutoComplete(mockData, ["convert", "--unknown"], { cwd }));

  // Handle empty input
  test.eq([], await runAutoComplete(mockData, [], { cwd }));

  // Handle option terminator
  test.eq(["source1.txt\n", "source2.txt\n"], await runAutoComplete(mockData, ["--", "convert", ""], { cwd }));
  test.eq([], await runAutoComplete(mockData, ["--", "convert", "-"], { cwd }));

  // Edge cases
  test.eq(["file1.txt\n", "file2.txt\n"], await runAutoComplete(mockData, ["--output", ""], { cwd }));
  test.eq(["--format=json\n", "--format=xml\n"], await runAutoComplete(mockData, ["convert", "--format="], { cwd }));
  test.eq(["dest1.txt\n", "dest2.txt\n"], await runAutoComplete(mockData, ["convert", "source1.txt", ""], { cwd }));
  test.eq(["--output=file1.txt\n", "--output=file2.txt\n"], await runAutoComplete(mockData, ["--output=file"], { cwd }));
  test.eq(["json\n"], await runAutoComplete(mockData, ["convert", "--format", "j"], { cwd }));
}

function testCLIHelpHiddenSubcommands() {
  let output = "";
  using ref = addConsoleCallback((data) => output += data);
  void ref;

  printHelp({
    subCommands: {
      hidden: {
        hidden: true,
        description: "Hidden command",
      },
      visible: {
        description: "Visible command",
      },
    },
  });

  test.eq(`Subcommands:
  visible               Visible command
`, output);

  output = "";
  printHelp({
    subCommands: {
      "bump-hsts": {
        aliases: ["bumphsts"],
        description: "Bump HSTS",
      },
    },
  });
  test.eq(`Subcommands:
  bump-hsts             Bump HSTS
`, output);

  output = "";
  printHelp({
    subCommands: {
      "bump-hsts": {
        aliases: ["bumphsts"],
        description: "Bump HSTS",
        flags: { fast: { description: "Do it fast" } },
      },
    },
  }, { command: ["bumphsts"] });
  test.eq(`Subcommand: bump-hsts
  Description: Bump HSTS
  Options:
    --fast                Do it fast
`, output);
}

function testAutoCompleteCommandLineParsing() {
  // Basic cases
  test.eq(["a"], parseCommandLine(`a`));
  test.eq(["a", "b"], parseCommandLine(`a b`));
  test.eq(["a", "b", "c"], parseCommandLine(`a b c`));

  // Quoted strings
  test.eq(["a", "b c"], parseCommandLine(`a "b c"`));
  test.eq(["a", "b c"], parseCommandLine(`a 'b c'`));
  test.eq(["a", "b", "c d"], parseCommandLine(`a b "c d"`));
  test.eq(["a", "b", "c d"], parseCommandLine(`a b 'c d'`));

  // Escaped characters
  test.eq(["a", "b c"], parseCommandLine(`a b\\ c`));
  test.eq(["a", "b\"c"], parseCommandLine(`a b\\"c`));
  test.eq(["a", "b'c"], parseCommandLine(`a b\\'c`));

  // Mixed quotes and escapes
  test.eq(["a", "b c", "d"], parseCommandLine(`a "b c" d`));
  test.eq(["a", "b c", "d"], parseCommandLine(`a 'b c' d`));
  test.eq(["a", "b\"c", "d"], parseCommandLine(`a "b\\"c" d`));
  test.eq(["a", "b\\c d"], parseCommandLine(`a 'b\\'c' d`));

  // Nested quotes
  test.eq(["a", "b'c"], parseCommandLine(`a "b'c"`));
  test.eq(["a", 'b"c'], parseCommandLine(`a 'b"c'`));

  // Escaped quotes within quotes
  test.eq(["a", "b\"c"], parseCommandLine(`a "b\\"c"`));
  test.eq(["a", "b\\c"], parseCommandLine(`a 'b\\'c'`));

  // Empty strings
  test.eq(["a", ""], parseCommandLine(`a ""`));
  test.eq(["a", ""], parseCommandLine(`a ''`));

  // Complex cases
  test.eq(["a", "b c", "d e f"], parseCommandLine(`a "b c" "d e f"`));
  test.eq(["a", "b c", "d e f"], parseCommandLine(`a 'b c' 'd e f'`));
  test.eq(["a", "b c", "d e f"], parseCommandLine(`a "b c" 'd e f'`));
  test.eq(["a", "b c", "d e f"], parseCommandLine(`a 'b c' "d e f"`));
}



async function runWHAutoComplete(line: string, point?: number) {
  const env: Record<string, string> = { ...process.env, COMP_LINE: line };
  if (point !== undefined) {
    env.COMP_POINT = point.toString();
  }
  const subProcess = child_process.spawn(backendConfig.installationRoot + "/bin/wh", ["__autocomplete_wh"], {
    stdio: ['ignore', 'pipe', 'pipe'],  //no STDIN, we catch the reset
    detached: true, //separate process group so a terminal CTRL+C doesn't get sent to our subs (And we get to properly shut them down)
    env,
  });

  let output = "";

  const result = Promise.withResolvers<{ code: number | null; output: string }>();

  subProcess.stdout!.on('data', data => output += data);
  subProcess.on("exit", (code, signal) => result.resolve({ code, output }));
  subProcess.on("error", err => result.reject(err));

  return await result.promise;
}

async function testWHAutoComplete() {
  test.eq({ code: 0, output: "assetpack \n" }, await runWHAutoComplete(`wh assetpack`));
  test.eq({ code: 0, output: "autocompile \n" }, await runWHAutoComplete(`wh assetpack au`));
  test.eq({ code: 0, output: "compile \n" }, await runWHAutoComplete(`wh assetpack compile`));
  test.eq({ code: 0, output: /platform:/ }, await runWHAutoComplete(`wh assetpack compile `));
  test.eq({ code: 0, output: "authormode \n" }, await runWHAutoComplete(`wh assetpack compile platform:aut`));
  // ':' is a word seperator when autocompleting, so only content after that should be returned
  test.eq({ code: 0, output: "system/scripts/whcommands/assetpack.ts \n" }, await runWHAutoComplete(`wh run mod::system/scripts/whcommands/asset`));
  test.eq({ code: 0, output: "autocompile \n" }, await runWHAutoComplete(`wh run mod::system/scripts/whcommands/assetpack.ts au`));
}

function runWH(args: string[], env?: Record<string, string>) {
  const result = child_process.spawnSync(backendConfig.installationRoot + "/bin/wh", args, { encoding: "utf8", env: { ...process.env, ...env } });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

async function testDebugFlags() {
  const flagNames = getExtractedConfig("debug").flags.map(f => f.name);
  test.assert(flagNames.length > 0);
  const sortedFlags = flagNames.toSorted();

  // STORY: wh debug enable/disable autocomplete the (sorted) flag names
  for (const mode of ["enable", "disable"]) {
    const all = await runWHAutoComplete(`wh debug ${mode} `);
    test.eq(0, all.code);
    const suggestions = all.output.split("\n").filter(line => line).map(line => line.trim());
    test.eq(sortedFlags, suggestions.filter(name => flagNames.includes(name)), `all documented flags are suggested for '${mode}' in sorted order`);
    test.eq(suggestions.toSorted(), suggestions);

    const prefix = sortedFlags[0].substring(0, 2);
    const filtered = await runWHAutoComplete(`wh debug ${mode} ${prefix}`);
    test.eq(sortedFlags.filter(name => name.startsWith(prefix)), filtered.output.split("\n").filter(line => line).map(line => line.trim()).filter(name => flagNames.includes(name))); //'disable' may also suggest enabled undocumented flags
  }

  /* Not tested: `wh debug disable` also suggests globally enabled flags that aren't documented. The completions are
     served by the long running autocomplete service, which learns about a changed global debug configuration
     asynchronously. That can take a long time (eg. on overloaded CI servers), so a test that enables a flag and
     immediately completes would be flaky. `list-enabled-flags` (below) starts a new process and doesn't have this problem. */

  // STORY: wh debug list-enabled-flags lists the globally enabled flags, one per line
  {
    const testFlags = ["zz-test-flag-a", "zz-test-flag-b"];
    runWH(["debug", "disable", "--force", ...testFlags]); //start clean
    const enableResult = runWH(["debug", "enable", "--force", "zz-test-flag-b", "zz-test-flag-a"]);
    test.eq(0, enableResult.code, enableResult.stderr);
    try {
      const result = runWH(["debug", "list-enabled-flags"], { WEBHARE_DEBUG: "zz-test-flag-env" });
      test.eq(0, result.code, result.stderr);
      const lines = result.stdout.split("\n").filter(line => line);
      test.eq(testFlags, lines.filter(line => line.startsWith("zz-test-flag-")), "flags set through the environment of the process are not global flags");
      test.eq(lines.toSorted(), lines);
    } finally {
      runWH(["debug", "disable", "--force", ...testFlags]);
    }
  }
}

// formatTable replaces console.table in wh commands: plain aligned columns, one line per row
function testFormatTable() {
  ////////////////////////////////////////////////////////////////
  // STORY: Columns are aligned, numeric columns to the right
  test.eq([
    "name   count",
    "alpha      5",
    "b        123"
  ].join("\n"), formatTable([{ name: "alpha", count: 5 }, { name: "b", count: 123 }]));

  ////////////////////////////////////////////////////////////////
  // STORY: Columns can be selected and ordered
  test.eq("count  name\n    5  alpha", formatTable([{ name: "alpha", count: 5, skipped: true }], ["count", "name"]));

  ////////////////////////////////////////////////////////////////
  // STORY: Missing, null and undefined values are empty, and newlines don't break the row
  test.eq([
    "a    b  c",
    "x⏎y",
    "z⏎"
  ].join("\n"), formatTable([{ a: "x\ny", b: null }, { a: "z\r", c: undefined }]));

  ////////////////////////////////////////////////////////////////
  // STORY: Columns are aligned by display width: full-width characters and emoji take two columns, combining marks none
  test.eq([
    "name    count",
    "日本        1",
    "🎉x         2",
    "e\u0301e\u0301e\u0301e\u0301e\u0301       3",
    "abcdef      4"
  ].join("\n"), formatTable([{ name: "日本", count: 1 }, { name: "🎉x", count: 2 }, { name: "e\u0301".repeat(5), count: 3 }, { name: "abcdef", count: 4 }]));

  ////////////////////////////////////////////////////////////////
  // STORY: Dates, Temporal types, Money and objects are shown as text
  test.eq("v\n2026-01-02T03:04:05.000Z", formatTable([{ v: new Date("2026-01-02T03:04:05Z") }]));
  test.eq("v\n2026-01-02T03:04:05Z", formatTable([{ v: Temporal.Instant.from("2026-01-02T03:04:05Z") }]));
  test.eq("v\n2026-12-02", formatTable([{ v: Temporal.PlainDate.from("2026-12-02") }]));
  test.eq("    v\n  1.5\n12.25", formatTable([{ v: new Money("1.5") }, { v: new Money("12.25") }]), "Money is a number, so right-aligned");
  test.eq("v\n{ x: 1, y: [ 'a', 'b' ] }", formatTable([{ v: { x: 1, y: ["a", "b"] } }]));
  test.eq("v\ntrue", formatTable([{ v: true }]));
  test.eq("                   v\n12345678901234567890", formatTable([{ v: 12345678901234567890n }]), "bigints are numbers too, so right-aligned");

  ////////////////////////////////////////////////////////////////
  // STORY: No rows give no output
  test.eq("", formatTable([]));

  ////////////////////////////////////////////////////////////////
  // STORY: Large tables work (Math.max(...cells) would overflow the stack)
  test.eq(300_001, formatTable(Array.from({ length: 300_000 }, (_, idx) => ({ idx }))).split("\n").length);
}

test.runTests([
  testCLIMainParse,
  testCLISubCommandParse,
  testCLISubSubCommandParse,
  testCLITypes,
  testCLIRun,
  testCLIOptionTypes,
  testCLIAutoCompletion,
  testCLIHelpHiddenSubcommands,
  testAutoCompleteCommandLineParsing,
  testWHAutoComplete,
  testDebugFlags,
  testFormatTable,
]);
