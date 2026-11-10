.PHONY: test e2e package-chrome

test:
	node tests/test-filters.mjs
	node tests/test-github.mjs
	python3 tests/test_filters.py

# Needs `npm install` and Chromium (set CHROME_PATH if it isn't in /Applications).
e2e:
	node tests/e2e.mjs

package-chrome:
	scripts/package-chrome.sh
