# Chrome Web Store submission

Everything needed for the [Developer Dashboard](https://chrome.google.com/webstore/devconsole),
with answers matching the extension's actual behavior and the [privacy policy](../docs/privacy.md).
Requirements were checked against Google's documentation in November 2026; links to the sources
are at the end.

## Before the first upload

- [ ] 2-Step Verification is on for the developer Google account (required to publish).
- [ ] Publisher name and verified contact email are set (the email is shown on the listing).
- [ ] Trader / non-trader declaration (EU Digital Services Act) is made in account settings.
      A trader's legal name, address and phone number are shown publicly on every listing; a
      non-trader declaration tells EU users that consumer-protection rights don't apply. This is
      your own legal self-assessment.
- [ ] The privacy policy is live at https://aayy-dev.github.io/gh-release-finder/privacy/
      (GitHub Pages serving `docs/`).

## Package

```sh
make test && make e2e        # unit tests, then the browser tests
make package-chrome          # writes dist/release-finder-for-github-<version>.zip
```

Upload the zip under **Package**. `manifest.json` is at its root. Each upload needs a higher
`version` in `extension/manifest.json` (keep `MARKETING_VERSION` in the Safari project in step).

## Store listing tab

| Field | Value |
| --- | --- |
| Name | Release Finder for GitHub (from the manifest) |
| Summary | Search every release of a GitHub repository at once. Filter files by name, type, tag, size or date, then download. (from the manifest, 114 of 132 characters) |
| Category | Developer Tools |
| Language | English |
| Store icon | `chrome/icon-128.png` (96px artwork with 16px transparent padding) |
| Screenshots | `chrome/screenshot-1.png` … `screenshot-5.png` (1280×800) |
| Small promo tile | `chrome/promo-small-440x280.png` |
| Marquee promo tile | `chrome/promo-marquee-1400x560.png` (optional) |
| Homepage URL | https://aayy-dev.github.io/gh-release-finder/ |
| Support URL | https://aayy-dev.github.io/gh-release-finder/support/ |

### Description

```text
Find the file you need in any repository's releases without paging through release notes.

• Enter a repository (owner/repo or a link to it) and scan all of its releases at once.
• Filter as you type: by file name or extension, release tag, size, publish date, pre-release or draft status, or with a regular expression.
• Show only the newest N releases, and sort by date, size, downloads or name.
• View results as a list or grouped by release, with each file's size, date and download count.
• Download a file or open its release notes in one click.
• Results are cached on your device, so filtering again doesn't use up the API rate limit.
• Optional personal access token: raises the API limit from 60 to 5,000 requests per hour and lets you search private repositories you can access.

Privacy
There are no servers, analytics or ads, and the extension asks only for the storage permission. Searches go directly from your browser to the GitHub API. Recent repository names, cached release information, your last filter and your optional token stay on your device. The token is forgotten when you quit the browser unless you choose to remember it, in which case it is stored encrypted. Clear any of it in Settings.

Free and open source (GPL-3.0): https://github.com/aayy-dev/gh-release-finder

GitHub is a trademark of GitHub, Inc. This extension is not affiliated with or endorsed by GitHub.
```

## Privacy practices tab

**Single purpose description**

```text
Find and download files attached to a GitHub repository's releases. The user clicks the toolbar button to open the extension's page, enters a repository (owner/repo), and the extension lists that repository's releases and their files by calling the GitHub REST API (api.github.com) directly from the browser. The user filters the files with a built-in search syntax and downloads one through its normal github.com download link. The extension has no content scripts, does not read or modify web pages, and has no ads or analytics.
```

**Permission justification: `storage`**

```text
Keeps the user's own data on this device only: (1) an optional GitHub personal access token the user pastes in Settings, kept in session storage or, if the user chooses "Remember on this device", encrypted in local storage, and sent only to api.github.com in the Authorization header to raise GitHub's rate limit or to access the user's private repositories; (2) the user's 10 most recent repository names, last filter text and view preference. (Cached release information for the 5 most recently viewed repositories is kept in IndexedDB, which needs no permission.) Nothing is sent to the developer. Users can delete any of it in Settings, including with "Delete all data".
```

**Host permissions:** none requested. GitHub's API supports CORS for every origin, so the
extension needs no host access.

**Remote code:** *No, I am not using remote code.* All JavaScript is in the package; the
extension only fetches JSON data from api.github.com.

**Data usage**: what user data is collected (as the dashboard defines it):

| Category | Answer | Why |
| --- | --- | --- |
| Personally identifiable information | No | Release data is stored without author or uploader fields. |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | **Yes** | The optional token the user enters is stored on the device and sent to api.github.com. |
| Personal communications | No | |
| Location | No | |
| Web history | No | The extension can't see visited pages or tabs. |
| User activity | No | No click, keystroke or network monitoring. |
| Website content | **Yes** | Release information (text and links) returned by GitHub is cached on the device. A conservative answer: over-disclosing is harmless, a mismatch is not. |

**Certifications:** tick all three: not sold to third parties; not used or transferred for
purposes unrelated to the single purpose; not used for creditworthiness or lending.

**Privacy policy URL:** https://aayy-dev.github.io/gh-release-finder/privacy/

## Test instructions tab (optional)

```text
No account or login is needed. Click the toolbar button, enter cli/cli and press Enter, then type a filter such as "ext:pkg latest:2". Loading cli/cli takes 3 GitHub API requests. Without a token GitHub allows 60 requests per hour per IP address; if you see "GitHub rate limit reached", that message comes from GitHub and the limit resets within the hour. The optional token in Settings only raises that limit.
```

## Distribution tab

Visibility: Public. Regions: all. The extension is free.

## Sources

- [Privacy practices fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
- [User data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) and [program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
- [Listing images](https://developer.chrome.com/docs/webstore/images) and [listing fields](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [Trader declaration FAQ](https://developer.chrome.com/docs/webstore/program-policies/trader-verification-faq)
- [Permission warnings](https://developer.chrome.com/docs/extensions/reference/permissions-list)
- [Branding guidelines](https://developer.chrome.com/docs/webstore/branding) ("for" / "compatible with" naming)
