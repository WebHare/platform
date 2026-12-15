import { getAPIForRepo } from "@mod-devkit/lib/internal/deploy/devsupport";
import { getNewTokenURL, isGitHubForge } from "@mod-devkit/lib/internal/deploy/github";
import { getMergeRequestText, keepDraftPrefix } from "@mod-devkit/lib/internal/deploy/mergerequesttext";
import * as test from "@webhare/test-backend";

async function testAutomergeAPIs() {
  test.eq({ apiRoot: "https://gitlab.webhare.com", project: "group/project" }, getAPIForRepo("git@gitlab.webhare.com:group/project.git"));
  test.eq({ apiRoot: "https://gitlab.webhare.com", project: "group/project" }, getAPIForRepo("ssh://git@gitlab.webhare.com:group/project.git"));
  test.eq({ apiRoot: "https://gitlab.webhare.com", project: "group/project" }, getAPIForRepo("git@gitlab.webhare.com:group/project"));
  test.eq(null, getAPIForRepo("git@gitlab.webhare.com:group/project.gi"));
  test.eq({ apiRoot: "https://github.com", project: "owner/repo" }, getAPIForRepo("git@github.com:owner/repo.git"));
}

async function testGitHubHelpers() {
  test.assert(isGitHubForge("https://github.com"));
  test.assert(isGitHubForge("https://GitHub.com/"));
  test.assert(!isGitHubForge("https://gitlab.webhare.com"));
  test.assert(!isGitHubForge("https://github.example.com"));

  const url = new URL(getNewTokenURL());
  test.eq("https://github.com/settings/personal-access-tokens/new", url.origin + url.pathname);
  test.eq("write", url.searchParams.get("contents"));
  test.eq("write", url.searchParams.get("pull_requests"));
  test.eq("read", url.searchParams.get("actions"));
  test.eq(null, url.searchParams.get("target_name"));

  test.eq("WebHare", new URL(getNewTokenURL("WebHare")).searchParams.get("target_name"));
}

function testMergeRequestText() {
  const long = "Conversation list: D dismisses and A archives the selected conversation";
  test.eq({ title: long, description: "" }, getMergeRequestText([{ message: long, body: "" }]));
  test.eq({ title: "Fix", description: "```text\nDetails\n\nMore details\n```" }, getMergeRequestText([{ message: "Fix", body: "Details\n\nMore details\n" }]));
  //bodies are put in a code block, so mentions and GitLab quick actions are inert. the fence outlasts backticks in the body
  test.eq("````text\n/close\n```\n@someone\n````", getMergeRequestText([{ message: "Fix", body: "/close\n```\n@someone" }]).description);

  //newest first in, oldest first out
  test.eq({
    title: `2 commits: ${long}, Second`,
    description: `### \`${long}\`\n\n\`\`\`text\nWhy\n\`\`\`\n\n### \`Second\``
  }, getMergeRequestText([{ message: "Second", body: "" }, { message: long, body: "Why" }]));
  //subjects in the description are put in inline code, so mentions are inert. the delimiter outlasts backticks in the subject
  test.eq("### `Fix for @someone`\n\n### ``` `x` and ``y`` ```", getMergeRequestText([{ message: "`x` and ``y``" }, { message: "Fix for @someone" }]).description);

  const { title } = getMergeRequestText([{ message: "x".repeat(300) }]);
  test.eq(255, title.length);
  test.eq("…", title.at(-1));

  //an emoji (surrogate pair) at the cut-off point is dropped completely
  const emojiTitle = getMergeRequestText([{ message: "x".repeat(253) + "😀" + "x".repeat(10) }]).title;
  test.eq("x".repeat(253) + "…", emojiTitle);

  test.eq("Draft: New title", keepDraftPrefix("Draft: Old title", "New title"));
  test.eq("[Draft] New title", keepDraftPrefix("[Draft] Old title", "New title"));
  test.eq("New title", keepDraftPrefix("Old title", "New title"));
}

test.runTests([
  testAutomergeAPIs,
  testMergeRequestText,
  testGitHubHelpers
]);
