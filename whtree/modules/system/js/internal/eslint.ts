import { ESLint, type Linter } from "eslint";
import * as tsParser from "@typescript-eslint/parser";
import { buildRelaxedConfig, buildStrictConfig } from "@webhare/eslint-config";
import { backendConfig, parseResourcePath, toFSPath } from "@webhare/services";
import { whconstant_builtinmodules } from "./webhareconstants";
import { appendToArray } from "@webhare/std";
import { readFileSync } from "node:fs";
import type { ValidationMessageWithType } from "@mod-platform/js/devsupport/validation";
import { storeDiskFile } from "@webhare/system-tools";
import { getSharedTSProgram } from "@mod-platform/js/devsupport/sharedprograms";
import type ts from "typescript";

const typescriptFiles = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'];

function getDiskPath(resourcepath: string) {
  return resourcepath.startsWith('direct::') ? resourcepath.substring(8) : toFSPath(resourcepath);
}

/** Create a typescript-eslint parser that gets type information from an existing program instead of the project service.
    Only parses that ask for the project service get the program: eslint-plugin-import also uses this parser for the
    files a file imports, and removes projectService for those. Those files may not be in the program (eg when imported
    through a node_modules/@webhare symlink) and passing the program would make their parse fail. */
function createSharedProgramParser(program: ts.Program): Linter.Parser {
  return {
    meta: { name: "webhare-shared-program-parser" },
    parseForESLint(code: string, parserOptions?: tsParser.ParserOptions) {
      if (parserOptions?.projectService)
        parserOptions = { ...parserOptions, projectService: false, programs: [program] };
      return tsParser.parseForESLint(code, parserOptions);
    }
  } as Linter.Parser;
}

export type ESLintResult = {
  messages: ValidationMessageWithType[];
  fixes: Array<{
    resourcename: string;
    output: string;
  }>;
};

export async function handleLintingCommand(resources: Array<{
  resourcepath: string;
  contents?: string;
}>, options?: { fix: boolean; allowinlineconfig: boolean }): Promise<ESLintResult> {
  /* TODO can we combine TS and ES validation, as ES builds up a TS compiler anyway? */

  // Group resources per module
  const toProcess = new Array<{
    resourcepath: string;
    contents?: string;
    module: string;
  }>();

  const retval: ESLintResult = { messages: [], fixes: [] };

  for (const entry of resources) {
    const isjssdk = entry.resourcepath.startsWith('direct::' + backendConfig.installationRoot + "jssdk/");
    const module = isjssdk ? "jssdk" : parseResourcePath(entry.resourcepath)?.module;
    if (!module)
      throw new Error(`No module found for '${entry.resourcepath}`);

    const isPlatform = isjssdk || whconstant_builtinmodules.includes(module);
    toProcess.push({ ...entry, module: isPlatform ? "platform" : module });
  }

  for (const [module, entries] of Map.groupBy(toProcess, x => x.module)) {
    const isStrict = ["platform", "webhare_testsuite", "devkit"].includes(module);
    const tsconfigRootDir = module === "platform" ? backendConfig.installationRoot : backendConfig.module[module].root;
    const project = tsconfigRootDir + "tsconfig.json";
    const config = isStrict ? buildStrictConfig({ project, tsconfigRootDir }) : buildRelaxedConfig({ project, tsconfigRootDir });

    const eslintoptions: ESLint.Options = {
      cwd: '/', //without this, we risk "File ignored because outside of base path."
      overrideConfigFile: true, //needed or eslint will still look for an ondisk file
      overrideConfig: config,
      fix: options?.fix,
      allowInlineConfig: options?.allowinlineconfig,
      warnIgnored: true
    };

    let eslint: ESLint | undefined;

    /* If checkUsingTSC already built a program for this project, lint with that program instead of letting
       typescript-eslint's project service build another one. The program's source files come from disk, so we can
       only use it when linting unmodified disk files without fixes (fixing reparses the changed text) */
    const sharedProgram = options?.fix ? null : await getSharedTSProgram(project);
    let eslintWithSharedProgram: ESLint | undefined;
    const getESLintForSharedProgram = (program: ts.Program) => eslintWithSharedProgram ??= new ESLint({
      ...eslintoptions,
      overrideConfig: [
        ...config, {
          name: "WebHare checkmodule shared TypeScript program",
          files: typescriptFiles,
          languageOptions: { parser: createSharedProgramParser(program) }
        }
      ]
    });

    for (const entry of entries) {
      const diskpath = getDiskPath(entry.resourcepath);
      const diskdata = typeof entry.contents === "string" ? undefined : readFileSync(diskpath, 'utf8');
      const useSharedProgram = sharedProgram && diskdata !== undefined && sharedProgram.getSourceFile(diskpath)?.text === diskdata;
      const linter = useSharedProgram ? getESLintForSharedProgram(sharedProgram) : (eslint ??= new ESLint(eslintoptions));
      const entryResults = await linter.lintText(entry.contents ?? diskdata ?? "", { filePath: diskpath });
      if (entryResults.length) {
        if (typeof entryResults[0].output === "string") {
          retval.fixes.push({ resourcename: entry.resourcepath, output: entryResults[0].output });
        }

        // When fixing is enabled, write the fixed content to disk if it differs from the original content
        if (eslintoptions.fix && diskdata !== undefined && entryResults[0].output && entryResults[0].output !== entry.contents)
          await storeDiskFile(diskpath, entryResults[0].output, { overwrite: true });

        appendToArray(retval.messages, entryResults[0].messages.map((message): ValidationMessageWithType => ({
          line: message.line || 1,
          col: message.column || 1,
          //a simple JS parse error (eg Unexpected character '`'") will have ruleId null
          message: `${message.message} ${message.ruleId ? `(eslint rule: ${message.ruleId})` : "(eslint)"}`,
          type: message.severity === 2 ? "error" : "warning",
          source: "eslint",
          resourcename: entry.resourcepath
        })));
      }
    } //for every path in this module
  } //for every module (where we combine jssdk & builtin modules to one 'platform' module)
  return retval;
}
