/* Builds the title and description of the pull/merge requests created by devkit:automerge.
   By default GitHub and GitLab copy the title into the merge commit message, so it shouldn't be truncated more than
   necessary. The description gives reviewers the full commit messages */

export interface MergeRequestCommit {
  /** First line of the commit message */
  message: string;
  /** Rest of the commit message */
  body?: string;
}

//GitHub accepts titles of up to 256 characters, GitLab up to 255
const maxTitleLength = 255;
//GitHub accepts descriptions of up to 65536 characters
const maxDescriptionLength = 60000;

function limitLength(text: string, maxLength: number) {
  if (text.length <= maxLength)
    return text;
  //Don't cut a surrogate pair (eg. an emoji) in half
  return text.substring(0, maxLength - 1).replace(/[\uD800-\uDBFF]$/, "") + '…';
}

/** Put a commit body in a code block. Forges act on description text that a commit message ignores: an \@login
    notifies that user and GitLab executes quick actions (lines starting with eg. /close). Neither happens in a code block */
function quoteBody(body: string) {
  //The fence must be longer than any run of backticks in the body itself
  const fence = "`".repeat(Math.max(3, ...(body.match(/`+/g) ?? []).map(run => run.length + 1)));
  return `${fence}text\n${body}\n${fence}`;
}

/** Put a commit subject in inline code, so an \@login in it doesn't notify that user */
function quoteSubject(subject: string) {
  //The delimiter must be longer than any run of backticks in the subject itself
  const delimiter = "`".repeat(Math.max(1, ...(subject.match(/`+/g) ?? []).map(run => run.length + 1)));
  //Pad with spaces when the subject starts or ends with a backtick, so it doesn't merge with the delimiter
  const padding = subject.startsWith("`") || subject.endsWith("`") ? " " : "";
  return `${delimiter}${padding}${subject}${padding}${delimiter}`;
}

/** Keep GitLab's draft marker when replacing the title of an existing merge request, as removing it marks the merge request ready
    @param oldTitle - Current title of the merge request
    @param newTitle - New title
*/
export function keepDraftPrefix(oldTitle: string, newTitle: string): string {
  const prefix = oldTitle.match(/^\s*(draft:|\[draft\]|\(draft\))\s*/i)?.[0];
  return prefix ? limitLength(prefix + newTitle, maxTitleLength) : newTitle;
}

/** Get the title and description for a pull/merge request merging the specified commits
    @param commits - The commits to merge, newest first (as returned by git log)
*/
export function getMergeRequestText(commits: MergeRequestCommit[]): { title: string; description: string } {
  const chronological = commits.toReversed().map(c => ({ subject: c.message.split('\n')[0].trim(), body: c.body?.trim() ?? "" }));
  if (chronological.length === 1)
    return {
      title: limitLength(chronological[0].subject, maxTitleLength),
      description: chronological[0].body ? limitLength(quoteBody(chronological[0].body), maxDescriptionLength) : ""
    };

  const title = `${chronological.length} commits: ` + chronological.map(c => c.subject).join(', ');
  const description = chronological.map(c => `### ${quoteSubject(c.subject)}` + (c.body ? `\n\n${quoteBody(c.body)}` : "")).join("\n\n");
  return {
    title: limitLength(title, maxTitleLength),
    description: limitLength(description, maxDescriptionLength)
  };
}
