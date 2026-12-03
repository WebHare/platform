# Contributing

Thank you for considering a contribution to the WebHare Platform!

## Before you start

We recommend creating an issue describing the changes you want to make before
starting a (major) change to the WebHare Platform. This will help us to confirm
that we think your proposal is inside the scope of the project and will increase
the chance of your contribution being (quickly) accepted.

Contributions that might be out of scope for the general WebHare Platform may
be offered as separate modules, possibly requiring just a few additional hooks
to the WebHare Platform to allow your module to integrate with it. We are
generally open to adding additional hooks and integration points, especially if
we can build them in a way that makes them generally useful to other modules too.

## Pull requests

Contributions should come with automatic tests runnable by our CI (GitHub Actions)
whenever reasonably possible. CI on pull requests from forks starts after a maintainer
approves it.

When you open a pull request, fill in the sections of the
[pull request template](.github/pull_request_template.md). Deprecations and breaking
changes also need a release notes entry: a separate file in the directory for the
version in development, eg. `doc/release-notes/<version>/` (see the
[release notes README](doc/release-notes/README.md)).

## AI-assisted contributions

You're welcome to use AI tools, but you are responsible for every change you submit.
Only open a pull request if you have reviewed it thoroughly yourself and can answer
detailed questions about how and why it works. Please don't relay review questions
to your AI and paste back its answers.

If you can't review the changes in that much detail, open an
[issue](https://github.com/WebHare/platform/issues) instead. Describe what you want
to achieve and include the prompts you used or would suggest. That is often more
efficient for us than reviewing a generated patch, because we can generate and review
the change ourselves.

If you use an AI agent, point it at [AGENTS.md](AGENTS.md).
