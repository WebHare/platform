import { logDebug } from "@webhare/services/src/logging";
import { attempt } from "@webhare/std";
import * as child_process from "child_process";
import * as fs from "fs";
import * as path from "path";
import { simpleGit } from 'simple-git';

//TODO is this useful?  https://isomorphic-git.org/docs/en/snippets#use-native-git-credential-manager

export async function executeGitCommand(parameters: string[], { workingdir = "" } = {}) {
  // Launch a git subprocess with the specified parameters, capturing its output
  let output = '', errors = '';
  const proc = child_process.spawn("git", parameters, {
    cwd: workingdir,
    stdio: ["ignore", "pipe", "pipe"]
  });
  proc.stdout.on("data", data => output += data);
  proc.stderr.on("data", data => errors += data);

  const exitinfo = await new Promise<number | string>(resolve =>
    proc.on("exit", (code: number, signal: string) => resolve(signal || code)));

  logDebug("devkit:executegitcommand", { exitinfo, output, errors });
  return { exitcode: exitinfo, output: output + '\n' + errors };
}

export async function executeGitCommandForeground(parameters: string[], { workingdir = "" } = {}) {
  const proc = child_process.spawn("git", parameters, {
    cwd: workingdir,
    stdio: ["inherit", "inherit", "inherit"]
  });

  const exitinfo = await new Promise<number | string>(resolve =>
    proc.on("exit", (code: number, signal: string) => resolve(signal || code)));

  return exitinfo;
}

export function getGitRepoRoot(dir: string): string {
  dir = path.resolve(dir);
  while (dir) {
    const gitPath = path.join(dir, ".git");
    if (fs.existsSync(gitPath) && fs.statSync(gitPath).isDirectory())
      return dir;

    const parentDir = path.dirname(dir);
    if (parentDir === dir) {
      break;
    }
    dir = parentDir;
  }
  return "";
}

export async function getRepoInfo(dir: string, options: { branch?: string } = {}) {
  dir = path.resolve(dir); //clean it

  const repoRoot = getGitRepoRoot(dir);
  const subRoot = path.relative(repoRoot, dir);
  const gitty = simpleGit({ baseDir: dir });

  let branch;
  try {
    branch = options.branch || (await gitty.revparse(['--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
  } catch (e) {
    branch = options.branch || 'HEAD';
  }

  const head_oid = await attempt(() => gitty.revparse([branch]), '');
  const origin_oid = await attempt(() => gitty.revparse([`origin/${branch}`]), '');

  const remotes = await gitty.getRemotes(true);
  const remote_url = remotes.find(r => r.name === 'origin')?.refs?.fetch ?? "";

  const rawLog = await gitty.log(['-n', '100']);
  const logentries = rawLog.all;

  const status = await gitty.status();
  // if (!status.isClean()) console.error(status);
  const paths = status.files.map(f => ({ path: f.path })).filter(f => f.path.startsWith(subRoot));

  const result = {
    branch,
    head_oid,
    msg: "", //??
    origin_oid,
    remote_url,
    status: "ok",
    paths,
    commits: logentries.map(logentry =>
    ({
      date: new Date(logentry.date),
      id: logentry.hash,
      message: logentry.message,
      body: logentry.body,
      author: { name: logentry.author_name, email: logentry.author_email },
      parents: logentry.refs
    }))
  };
  return result;
}

export async function describeGitRepo(dir: string) {
  try {
    return await getRepoInfo(dir);
  } catch (e) {
    console.log("ERR", dir, e);
    return { status: "error" };
  }
}

/** Get the first line of a commit message, shortened for logging */
export function shortLogMessage(text: string) {
  text = text.split('\n')[0];
  if (text.length > 50)
    text = text.slice(0, 50) + '…';
  return text;
}
