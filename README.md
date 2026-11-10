# Release Finder for GitHub

[![Tests](https://github.com/aayy-dev/gh-release-finder/actions/workflows/test.yml/badge.svg)](https://github.com/aayy-dev/gh-release-finder/actions/workflows/test.yml)

Find and download any file from a GitHub repository's releases. Enter a repository, then filter
every release asset at once by name, type, tag, size, date and more, as you type.

Available as a browser extension for Chrome and Safari (macOS), plus an optional desktop app.

![Release Finder for GitHub](store/chrome/screenshot-1.png)

## Features

- Scans every release of a repository (`owner/repo`, or paste any github.com link to it).
- Filters as you type, with a search syntax or an Advanced panel that stay in sync.
- List or grouped-by-release views, showing each file's size, date and download count.
- Results are cached on your device, so filtering again doesn't use GitHub's rate limit.
- Optional personal access token for higher rate limits and private repositories.
- No servers, analytics or ads. The extension's only permission is `storage`.

## Filter syntax

Tokens are ANDed; commas inside a token mean "any of".

| Example | Meaning |
| --- | --- |
| `ipa` `"two words"` | filename contains |
| `.ipa,.apk` | filename contains any of |
| `-debug` | filename does not contain |
| `/^app-v\d+/i` | filename regex (flags `i`, `m`, `s`, `u`) |
| `ext:ipa,apk` `-ext:zip` | file extension |
| `tag:v2.*` `-tag:*beta*` | release tag (wildcards match the whole tag, otherwise contains) |
| `size:>50MB` `size:<1GB` `size:10MB..1GB` | at least / at most / between, inclusive (plain numbers are MB) |
| `after:2025-01-01` `before:2025-07` | published on or after / before (UTC; `YYYY`, `YYYY-MM` or `YYYY-MM-DD`) |
| `prerelease:exclude` `draft:only` | `include`, `exclude` or `only` |
| `latest:3` | only the newest 3 releases that have a match |
| `sort:largest` | `newest`, `oldest`, `largest`, `smallest`, `downloads`, `name` |

Regexes run on the host's engine: JavaScript's in the extension, Python's `re` in the desktop
app. Stick to common syntax (character classes, groups, alternation, anchors, quantifiers) to get
the same results in both. Name sorting can also differ slightly between them.

## Privacy

Searches go straight from your browser to the GitHub API. Recent repositories, cached results,
your filter and your optional token stay on your device. The token is kept in memory unless you
choose to remember it, in which case it is stored encrypted. See the
[privacy policy](https://aayy-dev.github.io/gh-release-finder/privacy/).

## Install from source

**Chrome:** open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and
choose the `extension/` folder.

**Safari (macOS 12.3+, Xcode 27+):**

1. Create `safari/Release Finder for GitHub/Local.xcconfig` containing
   `DEVELOPMENT_TEAM = <your Apple team ID>`. It's gitignored. Set the team there rather than in
   Xcode's Signing tab, which would write it into the project file.
2. Open `safari/Release Finder for GitHub/Release Finder for GitHub.xcodeproj` and Run. To use
   your own bundle ID, change `PRODUCT_BUNDLE_IDENTIFIER` on both targets; the extension's must
   be the app's plus `.Extension`.
3. Turn on the extension in Safari → Settings → Extensions. Unsigned builds need **Allow
   unsigned extensions** in Safari's Developer settings, which resets when Safari quits.

The Xcode project references each file in `extension/` individually. After adding or renaming a
file there, add it to the Extension target's resources in Xcode.

**Desktop app:** requires Python 3.10+ with Tk, `pip install customtkinter`, and the
[GitHub CLI](https://cli.github.com) signed in with `gh auth login`.

```sh
python3 desktop/release_finder.py
```

## Project layout

| Path | Contents |
| --- | --- |
| `extension/` | The browser extension, one source for Chrome and Safari |
| `safari/` | Xcode project that packages the extension as a macOS app |
| `desktop/` | Desktop app (customtkinter + `gh`) and its port of the filter engine |
| `tests/` | Shared filter cases for both engines, API client tests, browser tests |
| `docs/` | Website: privacy policy and support pages (GitHub Pages) |
| `store/` | Chrome Web Store and App Store submission notes, screenshots and promo images |
| `scripts/` | Packaging, icon and store-image generators |

## Development

```sh
make test             # filter engine (JS and Python) and API client tests
npm install           # once, for the browser tests
make e2e              # extension in Chromium against a mocked API (set CHROME_PATH if needed)
make package-chrome   # dist/release-finder-for-github-<version>.zip for the Chrome Web Store
```

`scripts/make-icons.sh` regenerates every icon, and `scripts/store-images.mjs` regenerates the
store screenshots and promo tiles. Keep `version` in `extension/manifest.json` and
`MARKETING_VERSION` in the Xcode project the same.

## License

[GPL-3.0](LICENSE). GitHub is a trademark of GitHub, Inc. This project is not affiliated with or
endorsed by GitHub.
