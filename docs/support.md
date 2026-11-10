---
title: Support
permalink: /support/
---

# Support

**Questions, bug reports and feature requests:** open an issue at
[github.com/aayy-dev/gh-release-finder/issues](https://github.com/aayy-dev/gh-release-finder/issues).

## Getting started

1. Click the Release Finder for GitHub button in your browser's toolbar. The finder opens in a tab.
   In Chrome, pin the button first from the Extensions (puzzle piece) menu.
2. Enter a repository as `owner/repo`, or paste any github.com link to it, and press Return.
3. Type a filter to narrow the files, for example `ext:pkg latest:1` for the newest `.pkg`.
   Open **Filter syntax** in the sidebar for everything you can type.

**Safari:** open the Release Finder for GitHub app once, then turn the extension on in
Safari → Settings → Extensions.

## Common questions

**"GitHub rate limit reached."** Without a token GitHub allows 60 requests per hour from your
network, and each 100 releases take one request. Results you've already loaded are cached, so
filtering them again doesn't use any requests. Add a personal access token in Settings to raise the
limit to 5,000 per hour. A fine-grained token with read-only **Contents** access is enough.

**Only 1,000 releases are shown.** Without a token, GitHub's API returns at most the 1,000 most
recent releases of a repository. Add a token in Settings to scan up to 10,000.

**A private repository says "not found".** Add a token in Settings that can read that repository.

[Privacy policy](../privacy/)
