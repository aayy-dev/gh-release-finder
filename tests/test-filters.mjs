// Run: node tests/test-filters.mjs
import { readFileSync } from 'node:fs';
import { applyFilter, parseQuery, parseTerms, serializeFilter, toRegexLiteral } from '../extension/filters.js';
import { parseRepo } from '../extension/github.js';

const { releases, cases, roundtrip, repos } = JSON.parse(readFileSync(new URL('./filter-cases.json', import.meta.url)));
let failures = 0;
let checks = 0;
const check = (ok, label, detail) => {
    checks++;
    if (!ok) { failures++; console.log(`FAIL ${label}\n     ${detail}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (const c of cases) {
    const { filter, errors } = parseQuery(c.query);
    if (c.expect) {
        const got = applyFilter(releases, filter).map((m) => m.asset.name);
        check(same(got, c.expect), `query ${JSON.stringify(c.query)}`, `got ${JSON.stringify(got)}`);
    }
    check(errors.length === (c.errors ?? 0), `errors for ${JSON.stringify(c.query)}`, `got ${JSON.stringify(errors)}`);
}

for (const q of roundtrip) {
    const out = serializeFilter(parseQuery(q).filter);
    check(out === q, `roundtrip ${JSON.stringify(q)}`, `got ${JSON.stringify(out)}`);
}

for (const [input, want] of Object.entries(repos)) {
    const got = parseRepo(input)?.key ?? null;
    check(got === want, `parseRepo ${JSON.stringify(input)}`, `got ${got}`);
}

// The Advanced panel's regex field: whatever is typed must read back as exactly
// one regex token, so it can never leak stray text into the query.
const regexInputs = ['apk', '/apk/', 'a/b', 'foo/', '/', '//', 'app-\\', 'app-\\d', '\\/', '\\\\/', '/apk/i', '/a/ /b/',
    'two words', '"quoted"', '/x/q'];
for (const input of regexInputs) {
    const literal = toRegexLiteral(input);
    const { filter } = parseQuery(literal);
    check(filter.regex === literal && filter.include.length === 0 && filter.exclude.length === 0,
        `toRegexLiteral ${JSON.stringify(input)}`, `literal ${JSON.stringify(literal)} parsed to ${JSON.stringify(filter)}`);
}
check(toRegexLiteral('/apk/i') === '/apk/i', 'toRegexLiteral keeps literals', toRegexLiteral('/apk/i'));
check(toRegexLiteral('a/b') === '/a\\/b/i', 'toRegexLiteral escapes slashes', toRegexLiteral('a/b'));
check(new RegExp('a\\/b', 'i').test('A/B'), 'escaped slash still matches', '');

// The Advanced panel's "contains" field treats everything as plain text.
check(same(parseTerms('ipa, apk  universal'), [['ipa', 'apk'], ['universal']]), 'parseTerms commas and spaces', JSON.stringify(parseTerms('ipa, apk  universal')));
check(same(parseTerms('-debug ext:ipa'), [['-debug'], ['ext:ipa']]), 'parseTerms is literal', JSON.stringify(parseTerms('-debug ext:ipa')));
const fromField = serializeFilter({ ...parseQuery('').filter, include: parseTerms('-debug ext:ipa') });
check(same(parseQuery(fromField).filter.include, [['-debug'], ['ext:ipa']]), 'literal terms survive the query', fromField);

console.log(failures ? `${failures} of ${checks} checks failed` : `All ${checks} checks passed`);
process.exit(failures ? 1 : 0);
