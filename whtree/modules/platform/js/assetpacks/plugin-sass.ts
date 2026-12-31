/* Based on https://www.npmjs.com/package/esbuild-sass-plugin/v/1.5.2
*/

"use strict";

import type * as esbuild from 'esbuild';
import { readFile } from "node:fs/promises";
import * as sass from "sass";
import * as compileutils from './compileutils';
import type { CaptureLoadPlugin } from './compiletask';
import { debugFlags } from '@webhare/env';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { emplace } from '@webhare/std';

function addUnderscoreToFilename(url: string) {
  const parts = url.split('/');
  parts[parts.length - 1] = '_' + parts[parts.length - 1];
  return parts.join('/');
}

/** Resolve a stylesheet. Ignores other files: a package path without extension may resolve to a JavaScript file, and we should then
    still try the other names for the stylesheet */
function resolveStylesheet(startingpoint: string, url: string): string | null {
  const target = compileutils.resolveWebHareAssetPath(startingpoint, url);
  return target && /\.(scss|sass|css)$/.test(target) ? target : null;
}

//Maximum number of deprecation warnings to show per build and per type
const maxSeparateDeprecationWarnings = 5;

class SassLoggerSession { //one SassLoggerSession is instantiated per build process
  deprecationCounts = new Map<string, number>();

  buildLogger() {
    return new SassLogger(this);
  }

  flush(): { warnings?: esbuild.PartialMessage[] } {
    if ([...this.deprecationCounts].some(([, count]) => count > maxSeparateDeprecationWarnings)) {
      const totals = [...this.deprecationCounts].map(([id, count]) => `${id}: ${count}`).join(", ");
      return { warnings: [{ text: `Not all deprecation warnings were printed. Totals: (${totals})` }] };
    }
    return {};
  }
}

class SassLogger { //one SassLogger is instantiated per build, so ideal for counting deprecations
  warnings = new Array<esbuild.PartialMessage>();
  session: SassLoggerSession;

  constructor(session: SassLoggerSession) {
    this.session = session;
  }

  warn = (message: string, opts: sass.LoggerWarnOptions) => {
    if (opts.deprecation) {
      const count = emplace(this.session.deprecationCounts, opts.deprecationType.id, {
        insert: () => 1,
        update: (old) => old + 1
      });
      if (count > maxSeparateDeprecationWarnings)
        return;
    }

    this.warnings.push({
      location: {
        column: opts.span?.start.column ?? 0,
        file: opts.span?.url?.pathname ?? "",
        line: opts.span?.start.line ?? 0
      },
      text: message
    });
  };

  debug = (message: string, opts: { span: sass.SourceSpan }) => {
    console.log("sass debug:", message, opts);
  };
}

// Compiles SASS to CSS
const SassImporter: sass.Importer = {
  canonicalize: async function (tocanonicalize: string, context: sass.CanonicalizeContext): Promise<URL | null> {
    let url = tocanonicalize;
    if (url.startsWith("~"))
      url = url.substring(1);

    let target: string | null = null;
    if (url.startsWith("file:///")) {
      const intermediate = url.substring(8);
      for (const withunderscore of [false, true])
        for (const ext of ['', '.scss', '.sass']) {
          const trypath = (withunderscore ? addUnderscoreToFilename(intermediate) : intermediate) + ext;
          if (existsSync(trypath)) {
            target = trypath;
            break;
          }
        }
    } else {
      const startingpoint = context.containingUrl?.pathname;
      if (startingpoint) {
        target = resolveStylesheet(startingpoint, url)
          || resolveStylesheet(startingpoint, url + ".scss")
          || resolveStylesheet(startingpoint, url + ".sass")
          || resolveStylesheet(startingpoint, addUnderscoreToFilename(url))
          || resolveStylesheet(startingpoint, addUnderscoreToFilename(url + ".scss"))
          || resolveStylesheet(startingpoint, addUnderscoreToFilename(url + ".sass"));
      }
    }

    if (debugFlags["assetpack"])
      console.log(`[assetpack] sass canonicalize: ${tocanonicalize} -> ${target ?? "(null)"}`);

    return target ? new URL("file:///" + target) : null;
  },
  load: async function (canonicalUrl: URL): Promise<sass.ImporterResult | null> {
    return {
      contents: await readFile(canonicalUrl, 'utf8'),
      syntax: canonicalUrl.toString().endsWith(".scss") ? "scss" : canonicalUrl.toString().endsWith(".sass") ? "indented" : "css"
    };
  }
};

// Compiles SASS to CSS
export default (captureplugin: CaptureLoadPlugin) => ({
  name: "sass",
  setup: (build: esbuild.PluginBuild) => {
    const session = new SassLoggerSession();

    build.onLoad({ filter: /.\.(scss|sass)$/, namespace: "file" }, async (args: esbuild.OnLoadArgs): Promise<esbuild.OnLoadResult> => {
      const errors = new Array<esbuild.PartialMessage>();
      const logger = session.buildLogger();

      let result;
      try {
        result = await sass.compileAsync(args.path, {
          importers: [SassImporter],
          alertColor: false,
          // verbose: true,
          logger
        });
      } catch (e) {
        if (e instanceof sass.Exception) {
          const splitstack = e.sassStack.split("\n")[0].match(/^(.*?) (\d+):(\d+)/);
          if (splitstack) {
            errors.push({ text: e.message, location: { file: resolve(splitstack[1]), line: parseInt(splitstack[2]), column: parseInt(splitstack[3]) } });
            return { errors };
          }
        }
        throw e;
      }

      //SASS plugin creates duplicate slashes, not sure why
      const watchFiles = result.loadedUrls.map(_ => _.pathname).map(pathname => pathname.startsWith("//") ? pathname.substring(1) : pathname);
      watchFiles.forEach(file => captureplugin.loadcache.add(file));

      return {
        contents: result.css,
        loader: "css",
        watchFiles,
        warnings: logger.warnings
      };
    });

    build.onEnd((result) => {
      return session.flush();
    });
  },
});
