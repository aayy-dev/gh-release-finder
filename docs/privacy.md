---
title: Privacy Policy
permalink: /privacy/
---

# Privacy Policy

**Release Finder for GitHub**: the browser extension for Chrome and Safari, its macOS app, and
the optional desktop app in its source repository.
Effective date: November 9, 2026

Release Finder for GitHub is an independent open-source project by an individual developer. It is
not affiliated with or endorsed by GitHub, Inc.

## The short version

- The developer does not collect, receive, store, sell, or share any of your data. There is no
  developer server, no analytics, no tracking, and no ads.
- When you search, your browser sends the request **directly to GitHub's API** (`api.github.com`).
- Everything the extension remembers stays **on your device**, and you can delete it at any time.

## What the extension handles

| Data | Why | Where it is kept | Where it is sent |
| --- | --- | --- | --- |
| Repository names you search for (for example `cli/cli`) | To look up that repository's releases, and to suggest your recent searches | On your device: your 10 most recent searches | To `api.github.com`, as part of the request you make |
| Release information returned by GitHub (release names, tags, dates, file names, sizes, download counts, and download links) | To show and filter results without asking GitHub again | On your device: cached for your 5 most recently loaded repositories | Not sent anywhere |
| Your filter text and layout preference | To restore your last view | On your device | Not sent anywhere |
| An optional GitHub personal access token that you paste in Settings | To raise GitHub's rate limit and let you search private repositories you can access | On your device. By default it is kept only in memory until you quit the browser. If you choose "Remember on this device", it is stored encrypted (AES-GCM) with a key generated on your device and kept in the same browser profile. That keeps it out of plain view, but software that can read your browser's files could recover it | Only to `api.github.com`, in the `Authorization` header of your requests |

The extension asks for only one browser permission, storage. It does not read or change the web
pages you visit, cannot see your browsing history or other tabs, and runs no code from outside
its package. Requests to GitHub do not include your github.com cookies. Download and release
links open GitHub's normal pages in your browser.

## Third parties

Requests go straight from your browser to GitHub, which processes them under the
[GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
Like any website, GitHub receives standard request information such as your IP address. The
developer has no access to these requests or their responses.

## Keeping and deleting your data

Everything stays until you delete it. In the extension's **Settings**:

- **Remove token** deletes the token, and the results that were loaded with it. A token you did
  not ask to remember is forgotten when you quit the browser, and results loaded with it are
  deleted the next time the extension opens.
- **Clear cached releases** deletes all cached release information.
- **Clear search history** deletes your recent repository names.
- **Delete all data** deletes everything above, plus your saved filter and layout preference.

Removing the extension from Chrome deletes all of its data. In Safari, use **Delete all data**
before removing the extension to be sure everything is deleted.

You can revoke a token at any time on GitHub under
[Settings → Developer settings → Personal access tokens](https://github.com/settings/personal-access-tokens).

## Desktop app

The optional Python desktop app in the source repository uses the GitHub CLI (`gh`), which you
install and sign in to yourself; the app never reads your GitHub credentials. It saves your
recent repository names, last filter, and layout preference in `~/.config/gh-release-finder.json`,
readable only by your user account, and sends requests only to GitHub through `gh`. Delete that
file to remove its data.

## Chrome Web Store Limited Use

The use of information handled by this extension adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including the Limited Use requirements.

## Children

Release Finder for GitHub is a developer tool and is not directed to children.

## Changes

Changes to this policy will be posted on this page with a new effective date. The full history
is available in the [source repository](https://github.com/aayy-dev/gh-release-finder/commits/main/docs/privacy.md).

## Contact

Questions or requests: open an issue at
[github.com/aayy-dev/gh-release-finder/issues](https://github.com/aayy-dev/gh-release-finder/issues).
