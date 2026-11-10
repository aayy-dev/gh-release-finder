// Filter query language shared by the search box and the Advanced panel.
// The query string is the source of truth: the Advanced panel reads from
// parseQuery() and writes back through serializeFilter().
// desktop/release_filters.py is a Python port; both run tests/filter-cases.json.
//
// Syntax (tokens are ANDed; commas inside a token mean "any of"):
//   ipa  .ipa,.apk  "two words"   filename contains
//   -debug  -arm64,x86            filename does not contain
//   /^app-v\d+/i                  filename matches regex (flags i, m, s, u)
//   ext:ipa,apk   -ext:zip        file extension
//   tag:v2.*  -tag:*beta*         tag (wildcards = full match, otherwise contains)
//   size:>50MB  size:<1GB  size:10MB..200MB   at least / at most / between,
//                                 inclusive (bare numbers are MB)
//   after:2025-01-01  before:2025-07          published on or after / before
//                                 (UTC; YYYY, YYYY-MM or YYYY-MM-DD)
//   prerelease:include|exclude|only   draft:include|exclude|only
//   latest:3                      only the newest 3 releases with a match
//   sort:newest|oldest|largest|smallest|downloads|name

export const SORTS = ['newest', 'oldest', 'largest', 'smallest', 'downloads', 'name'];

const MODE_ALIASES = new Map([
    ['include', 'include'], ['yes', 'include'], ['true', 'include'], ['all', 'include'],
    ['exclude', 'exclude'], ['no', 'exclude'], ['false', 'exclude'], ['none', 'exclude'],
    ['only', 'only'],
]);
const UNITS = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
const KEYS = ['ext', 'tag', 'size', 'after', 'before', 'prerelease', 'pre', 'draft', 'latest', 'sort'];
const NEGATABLE_KEYS = new Set(['ext', 'tag']);
const REGEX_FLAGS = 'imsu';
const MAX_LATEST = 10000;

export function emptyFilter() {
    return {
        include: [],        // array of groups; each group is an array of alternatives
        exclude: [],
        exts: [],
        excludeExts: [],
        regex: '',          // "/source/flags"
        tags: [],
        excludeTags: [],
        minSize: '',
        maxSize: '',
        after: '',
        before: '',
        prerelease: 'include',
        draft: 'include',
        latest: null,
        sort: 'newest',
    };
}

// Splits on whitespace outside double quotes. A token starting with "/" is a
// regex literal and may contain spaces until its closing unescaped slash.
function tokenize(query) {
    const tokens = [];
    let i = 0;
    while (i < query.length) {
        while (i < query.length && /\s/.test(query[i])) i++;
        if (i >= query.length) break;

        let token = '';
        if (query[i] === '/') {
            let j = i + 1;
            while (j < query.length && query[j] !== '/') j += query[j] === '\\' ? 2 : 1;
            if (j < query.length) {
                j++;
                while (j < query.length && /[a-z]/i.test(query[j])) j++;
                tokens.push(query.slice(i, j));
                i = j;
                continue;
            }
        }
        let inQuotes = false;
        while (i < query.length && (inQuotes || !/\s/.test(query[i]))) {
            if (query[i] === '"') inQuotes = !inQuotes;
            token += query[i++];
        }
        tokens.push(token);
    }
    return tokens;
}

const unquote = (s) => s.replace(/"/g, '');
const splitList = (s) => unquote(s).split(',').map((v) => v.trim()).filter(Boolean);
const normalizeExt = (e) => e.toLowerCase().replace(/^\.+/, '');
const isSizeUnit = (token) => /^(b|kb|mb|gb)$/i.test(token);

function editDistanceAtMostOne(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1)          // substitution
        || a.slice(i + 1) === b.slice(i)              // a has an extra character
        || a.slice(i) === b.slice(i + 1);             // b has an extra character
}

// Plain filename terms, as typed in the Advanced panel's "contains" field:
// spaces separate required terms, commas separate alternatives. Unlike
// parseQuery, "-" and "key:" have no special meaning here.
export function parseTerms(text) {
    return tokenize(text.replace(/\s*,\s*/g, ','))
        .map((token) => splitList(token).map((v) => v.toLowerCase()))
        .filter((group) => group.length > 0);
}

function countTrailingBackslashes(text) {
    let n = 0;
    while (n < text.length && text[text.length - 1 - n] === '\\') n++;
    return n;
}

// The Advanced panel's regex field accepts a complete /source/flags literal, or
// a bare pattern that is wrapped as /pattern/i. Slashes are escaped so the
// result always reads back as a single regex token.
export function toRegexLiteral(text) {
    const s = text.trim();
    if (!s) return '';
    const { filter } = parseQuery(s);
    if (filter.regex === s && filter.include.length === 0 && filter.exclude.length === 0) return s;
    let source = s.replace(/\\[\s\S]|\//g, (m) => (m === '/' ? '\\/' : m));
    if (countTrailingBackslashes(source) % 2 === 1) source += '\\';
    return `/${source}/i`;
}

export function parseQuery(query) {
    const filter = emptyFilter();
    const errors = [];
    const tokens = tokenize(query);

    for (let t = 0; t < tokens.length; t++) {
        const raw = tokens[t];
        const regexMatch = raw.match(/^\/([\s\S]+)\/([a-z]*)$/i);
        if (regexMatch) {
            if (filter.regex) errors.push('Only one regex is supported; using the last one.');
            filter.regex = raw;
            const err = regexError(raw);
            if (err) errors.push(err);
            continue;
        }

        const negated = raw.length > 1 && raw[0] === '-';
        const body = negated ? raw.slice(1) : raw;
        const keyMatch = body.match(/^([a-z]+):([\s\S]*)$/i);
        const key = keyMatch ? keyMatch[1].toLowerCase() : null;
        let value = keyMatch ? unquote(keyMatch[2]).trim() : '';

        if (key && KEYS.includes(key) && negated && !NEGATABLE_KEYS.has(key)) {
            errors.push(`"-${key}:" isn't supported; remove the "-".`);
            continue;
        }

        switch (key && KEYS.includes(key) ? key : null) {
            case 'ext':
                (negated ? filter.excludeExts : filter.exts).push(...splitList(value).map(normalizeExt));
                break;
            case 'tag':
                (negated ? filter.excludeTags : filter.tags).push(...splitList(value));
                break;
            case 'size': {
                // Allow a space before the unit: "size:>50 MB".
                if (/[0-9]$/.test(value) && t + 1 < tokens.length && isSizeUnit(tokens[t + 1])) value += tokens[++t];
                const v = value.replace(/\s/g, '');
                const range = v.match(/^(.*)\.\.(.*)$/);
                let bounds;
                if (range) bounds = [range[1] || null, range[2] || null];
                else if (/^>=?/.test(v)) bounds = [v.replace(/^>=?/, ''), null];
                else if (/^<=?/.test(v)) bounds = [null, v.replace(/^<=?/, '')];
                if (!bounds || (bounds[0] === null && bounds[1] === null) || bounds.includes('')) {
                    errors.push(`size: needs >, < or a range like 10MB..200MB (got "${v}").`);
                    break;
                }
                if (bounds[0] !== null) filter.minSize = bounds[0];
                if (bounds[1] !== null) filter.maxSize = bounds[1];
                for (const s of bounds) {
                    if (s !== null && parseSize(s) === null) errors.push(`Unrecognised size "${s}". Use e.g. 500KB, 50MB, 1.5GB.`);
                }
                break;
            }
            case 'after':
            case 'before':
                if (parseDate(value) === null) errors.push(`${key}: expects a date like 2025-01-31 (got "${value}").`);
                filter[key] = value;
                break;
            case 'prerelease':
            case 'pre':
            case 'draft': {
                const mode = MODE_ALIASES.get(value.toLowerCase());
                if (!mode) errors.push(`${key}: expects include, exclude or only.`);
                else filter[key === 'draft' ? 'draft' : 'prerelease'] = mode;
                break;
            }
            case 'latest': {
                const n = /^[0-9]+$/.test(value) ? Number(value) : NaN;
                if (!(n >= 1 && n <= MAX_LATEST)) errors.push(`latest: expects a whole number from 1 to ${MAX_LATEST}, e.g. latest:3.`);
                else filter.latest = n;
                break;
            }
            case 'sort': {
                const s = value.toLowerCase();
                if (!SORTS.includes(s)) errors.push(`sort: expects one of ${SORTS.join(', ')}.`);
                else filter.sort = s;
                break;
            }
            default: {
                // Anything else, including unknown keys like "c:foo", is plain text.
                const suggestion = key && key.length >= 3 && KEYS.find((k) => editDistanceAtMostOne(key, k));
                if (suggestion) errors.push(`Unknown filter "${key}:"; did you mean "${suggestion}:"? Treating it as text.`);
                const alternatives = splitList(body).map((v) => v.toLowerCase());
                if (alternatives.length === 0) break;
                if (negated) filter.exclude.push(...alternatives);
                else filter.include.push(alternatives);
            }
        }
    }
    return { filter, errors };
}

function quoteIfNeeded(value) {
    return /[\s:"]|^[-/]/.test(value) ? `"${value.replace(/"/g, '')}"` : value;
}

const joinList = (values) => values.map(quoteIfNeeded).join(',');

// Include groups as they appear in the "Filename contains" field.
export function formatIncludeGroups(groups) {
    return groups.map(joinList).join(' ');
}

export function serializeFilter(f) {
    const parts = [];
    if (f.include.length) parts.push(formatIncludeGroups(f.include));
    if (f.exclude.length) parts.push(`-${joinList(f.exclude)}`);
    if (f.regex) parts.push(f.regex);
    if (f.exts.length) parts.push(`ext:${joinList(f.exts)}`);
    if (f.excludeExts.length) parts.push(`-ext:${joinList(f.excludeExts)}`);
    if (f.tags.length) parts.push(`tag:${joinList(f.tags)}`);
    if (f.excludeTags.length) parts.push(`-tag:${joinList(f.excludeTags)}`);
    if (f.minSize && f.maxSize) parts.push(`size:${quoteIfNeeded(`${f.minSize}..${f.maxSize}`)}`);
    else if (f.minSize) parts.push(`size:${quoteIfNeeded(`>${f.minSize}`)}`);
    else if (f.maxSize) parts.push(`size:${quoteIfNeeded(`<${f.maxSize}`)}`);
    if (f.after) parts.push(`after:${quoteIfNeeded(f.after)}`);
    if (f.before) parts.push(`before:${quoteIfNeeded(f.before)}`);
    if (f.prerelease !== 'include') parts.push(`prerelease:${f.prerelease}`);
    if (f.draft !== 'include') parts.push(`draft:${f.draft}`);
    if (f.latest) parts.push(`latest:${f.latest}`);
    if (f.sort !== 'newest') parts.push(`sort:${f.sort}`);
    return parts.join(' ');
}

export function parseSize(text) {
    const m = String(text).trim().toLowerCase().match(/^([0-9]+(?:\.[0-9]+)?)\s*(b|kb|mb|gb)?$/);
    return m ? Math.round(Number(m[1]) * UNITS[m[2] || 'mb']) : null;
}

// Returns epoch milliseconds (UTC) for YYYY, YYYY-MM or YYYY-MM-DD, or null.
export function parseDate(text) {
    const m = String(text).trim().match(/^([0-9]{4})(?:-([0-9]{1,2}))?(?:-([0-9]{1,2}))?$/);
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2] || 1), Number(m[3] || 1)];
    if (year < 1000) return null;
    const t = Date.UTC(year, month - 1, day);
    const d = new Date(t);
    // Rejects impossible dates such as 2025-02-30 instead of rolling them over.
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? t : null;
}

function regexError(literal) {
    const flags = literal.match(/\/([a-z]*)$/i)[1];
    if ([...flags].some((c, i) => !REGEX_FLAGS.includes(c) || flags.indexOf(c) !== i)) {
        return `Unsupported regex flags "${flags}"; use any of i, m, s, u.`;
    }
    try {
        toRegExp(literal);
        return null;
    } catch (e) {
        return `Invalid regex: ${e.message}`;
    }
}

function toRegExp(literal) {
    const m = literal.match(/^\/([\s\S]+)\/([a-z]*)$/i);
    return new RegExp(m[1], m[2]);
}

// Tags are compared lowercased, so case-insensitivity doesn't depend on the
// regex engine's case-folding rules.
function tagMatcher(pattern) {
    const needle = pattern.toLowerCase();
    if (/[*?]/.test(needle)) {
        const escaped = needle.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\s\\S]*').replace(/\?/g, '[\\s\\S]');
        const re = new RegExp(`^${escaped}$`);
        return (tag) => re.test(tag.toLowerCase());
    }
    return (tag) => tag.toLowerCase().includes(needle);
}

function modeAllows(mode, flag) {
    return mode === 'include' || (mode === 'only' ? flag : !flag);
}

// Returns predicates over releases and assets. Invalid parts are ignored so a
// half-typed query never blanks the results.
export function compileFilter(f) {
    let regex = null;
    try { regex = f.regex && !regexError(f.regex) ? toRegExp(f.regex) : null; } catch { /* reported by parseQuery */ }
    const tags = f.tags.map(tagMatcher);
    const excludeTags = f.excludeTags.map(tagMatcher);
    const minSize = f.minSize ? parseSize(f.minSize) : null;
    const maxSize = f.maxSize ? parseSize(f.maxSize) : null;
    const after = f.after ? parseDate(f.after) : null;
    const before = f.before ? parseDate(f.before) : null;

    const releaseOk = (r) => {
        if (!modeAllows(f.prerelease, r.prerelease) || !modeAllows(f.draft, r.draft)) return false;
        if (tags.length && !tags.some((m) => m(r.tag))) return false;
        if (excludeTags.some((m) => m(r.tag))) return false;
        // Undated releases never satisfy a date bound.
        const published = r.published ? Date.parse(r.published) : NaN;
        if (after !== null && !(published >= after)) return false;
        if (before !== null && !(published < before)) return false;
        return true;
    };

    const assetOk = (a) => {
        const name = a.name.toLowerCase();
        if (!f.include.every((group) => group.some((term) => name.includes(term)))) return false;
        if (f.exclude.some((term) => name.includes(term))) return false;
        if (f.exts.length && !f.exts.some((e) => name.endsWith(`.${e}`))) return false;
        if (f.excludeExts.some((e) => name.endsWith(`.${e}`))) return false;
        if (regex && !regex.test(a.name)) return false;
        if (minSize !== null && a.size < minSize) return false;
        if (maxSize !== null && a.size > maxSize) return false;
        return true;
    };

    return { releaseOk, assetOk };
}

// GitHub data always has a date (drafts fall back to created_at); anything
// undated sorts as the newest.
const releaseTime = (r) => (r.published ? Date.parse(r.published) : Number.MAX_SAFE_INTEGER);
const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

const COMPARATORS = {
    newest: (x, y) => releaseTime(y.release) - releaseTime(x.release),
    oldest: (x, y) => releaseTime(x.release) - releaseTime(y.release),
    largest: (x, y) => y.asset.size - x.asset.size,
    smallest: (x, y) => x.asset.size - y.asset.size,
    downloads: (x, y) => y.asset.downloads - x.asset.downloads,
    name: (x, y) => compareNames(x.asset.name, y.asset.name),
};

// Returns matching { release, asset } pairs, honouring latest: and sort:.
export function applyFilter(releases, f) {
    const { releaseOk, assetOk } = compileFilter(f);
    const newestFirst = [...releases].sort((a, b) => releaseTime(b) - releaseTime(a));

    const matches = [];
    let releaseCount = 0;
    for (const release of newestFirst) {
        if (f.latest && releaseCount >= f.latest) break;
        if (!releaseOk(release)) continue;
        const hits = release.assets.filter(assetOk);
        if (hits.length === 0) continue;
        releaseCount++;
        for (const asset of hits) matches.push({ release, asset });
    }

    // Array.prototype.sort is stable, so ties keep newest-first order.
    return matches.sort(COMPARATORS[f.sort] || COMPARATORS.newest);
}
