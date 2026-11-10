# Mac App Store submission (Safari extension)

Everything needed for [App Store Connect](https://appstoreconnect.apple.com), with answers
matching the app's actual behavior and the [privacy policy](../docs/privacy.md). Requirements were
checked against Apple's documentation in November 2026; links to the sources are at the end.

## Before the first upload

- [ ] Apple Developer Program membership is active and the Free Apps agreement is accepted.
- [ ] EU Digital Services Act trader status is declared (Business → Agreements → Compliance).
      Traders' address, phone and email are shown on EU product pages; Apple notes that
      hobbyists with no intent to commercialize "may not be considered a trader". This is your
      own legal self-assessment.
- [ ] The bundle IDs `dev.aayy.ReleaseFinder` and `dev.aayy.ReleaseFinder.Extension` are
      registered (Xcode's automatic signing does this on the first archive).
- [ ] The privacy policy and support pages are live on GitHub Pages.

## Build and upload

1. Put your team ID in `safari/Release Finder for GitHub/Local.xcconfig` (gitignored):
   `DEVELOPMENT_TEAM = <your team ID>`.
2. Bump the version if needed: `MARKETING_VERSION` (both targets) must match
   `extension/manifest.json`; increase `CURRENT_PROJECT_VERSION` for every upload.
3. In Xcode: Product → Archive, then Distribute App → App Store Connect → Upload.
4. Test the build through TestFlight in Safari before submitting: scanning with and without a
   token, downloads, and the enable flow.

The built app already includes `LSApplicationCategoryType` (Developer Tools) and
`ITSAppUsesNonExemptEncryption = NO`, so App Store Connect won't ask export-compliance questions.

## App information

| Field | Value |
| --- | --- |
| Name | Release Finder for GitHub (25 of 30 characters). See the naming note below. |
| Subtitle | Search every release at once |
| Bundle ID | dev.aayy.ReleaseFinder |
| SKU | release-finder-mac |
| Primary category | Developer Tools |
| Secondary category | Utilities |
| Content rights | Yes, the app accesses third-party content: it shows release information from GitHub's public API at the user's request, as GitHub's Terms of Service (section H, API Terms) allow. |
| Age rating | 4+: answer None/No to every question, including **Unrestricted Web Access: No** (links open in Safari; the app has no in-app browser). |
| Price | Free |

**Naming note:** Apple's guideline 4.1(c) says apps can't use another developer's brand in their
name without approval. "for GitHub" describes compatibility, but App Review may still object. If
it does, change only the App Store name, for example to "Release Finder: Asset Search". The
bundle ID and extension don't need to change.

## Version information

**Promotional text** (170 max)

```text
Find the file you need in any repository's releases. Filter by name, type, tag, size or date as you type, then download in one click.
```

**Description**

```text
Release Finder for GitHub is a Safari extension that lists every file attached to a repository's releases in one place, so you can find the build you need without paging through release notes.

• Enter a repository (owner/repo or a link to it) and scan all of its releases at once.
• Filter as you type: by file name or extension, release tag, size, publish date, pre-release or draft status, or with a regular expression.
• Show only the newest N releases, and sort by date, size, downloads or name.
• View results as a list or grouped by release, with each file's size, date and download count.
• Download a file or open its release notes in one click.
• Results are cached on your Mac, so filtering again doesn't use up the API rate limit.
• Optional personal access token: raises the API limit from 60 to 5,000 requests per hour and lets you search private repositories you can access.

After installing, open the app and turn on the extension in Safari Settings → Extensions. Then click the Release Finder button in Safari's toolbar.

Privacy: no servers, analytics or ads, and the extension doesn't access the websites you visit. Searches go directly from Safari to the GitHub API, and everything the extension remembers stays on your Mac.

Free and open source under the GNU GPL v3.

GitHub is a trademark of GitHub, Inc. This app is not affiliated with or endorsed by GitHub.
```

**Keywords** (100 bytes max; no trademarks)

```text
download,asset,repository,developer,binary,build,filter,installer,version,open source,devtools
```

| Field | Value |
| --- | --- |
| Support URL | https://aayy-dev.github.io/gh-release-finder/support/ |
| Marketing URL | https://aayy-dev.github.io/gh-release-finder/ |
| Privacy Policy URL | https://aayy-dev.github.io/gh-release-finder/privacy/ |
| Copyright | `2026 aay`, matching `NSHumanReadableCopyright` in the Xcode project (if you use your legal name instead, change both) |
| Screenshots | `mac/screenshot-1.png` … `screenshot-5.png` (2560×1600, no alpha channel) |

Apple requires the support page to include real contact information. The support page points to
GitHub Issues. If App Review asks for more, add an email address that you monitor to
`docs/support.md`.

## App Privacy

Choose **"No, we do not collect data from this app."** The app and extension send nothing to the
developer and include no third-party SDKs. Apple counts data as "collected" only if the developer
or its partners can access it beyond servicing the request in real time. The only network
requests go from Safari directly to GitHub at the user's request, and everything stored stays on
the device.

## App Review information

Leave **Sign-in required** unchecked.

**Notes**

```text
This app is the container for a Safari web extension. Its window explains the extension, shows whether it is enabled, and links to help, the privacy policy and the source code.

To review:
1. Launch the app and click "Quit and Open Safari Settings…", then enable "Release Finder for GitHub" in Safari > Settings > Extensions.
2. Click the extension's toolbar button. It opens the extension's page in a new Safari tab.
3. Enter cli/cli as the repository and press Return.
4. Type a filter such as "ext:pkg latest:2" to narrow the list, then click Download to download a file from github.com.

No account or login is needed. Loading cli/cli takes 3 GitHub API requests. Without a token GitHub allows 60 requests per hour per IP address; if "GitHub rate limit reached" appears, that message comes from GitHub and the limit resets within the hour. The optional token in Settings only raises that limit and isn't needed for review.

External service: the GitHub REST API (api.github.com), called directly from Safari. There is no developer server, no analytics, no ads and no in-app purchases. The extension requests no website-access permissions.

Entitlements: App Sandbox and Hardened Runtime on both targets. The container app also has "Outgoing Network Connections", because WebKit's content process for the app's own window (a WKWebView showing bundled HTML) is terminated without it; the app itself makes no network requests.
```

## Sources

- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) (2.3, 2.4.5, 4.1, 4.2, 4.4, 5.1.1, 5.2)
- [App Privacy details](https://developer.apple.com/app-store/app-privacy-details/)
- [Screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications)
- [Age ratings](https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions)
- [Export compliance](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations)
- [EU Digital Services Act trader requirements](https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements)
- [Platform version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information) (field limits, support URL)
