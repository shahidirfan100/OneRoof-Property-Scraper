# API Discovery - OneRoof.co.nz

## Summary

OneRoof.co.nz uses Next.js App Router with React Server Components (RSC) streaming. There is no traditional REST or GraphQL API accessible from the browser. All property data is embedded in the initial HTML page via `self.__next_f.push()` RSC payloads.

## Discovery Process

### Attempt 1: Next.js `__NEXT_DATA__` ❌
- Standard Next.js SSG/ISR data hook `__NEXT_DATA__` is not present. OneRoof uses the newer App Router which streams RSC data differently.

### Attempt 2: `_next/data/` build-ID JSON ❌
- The `/_next/data/{buildId}/search/...json` endpoint returned 404. OneRoof does not use static generation with JSON data files.

### Attempt 3: URLScan.io network analysis 🔍
- URLScan.io scans of `https://www.oneroof.co.nz/search/houses-for-sale` showed:
  - The page blocks automated scanners (403 from URLScan.io API)
  - No XHR/Fetch API calls to `/api/`, `/graphql`, or similar endpoints found in the JS bundles
  - Only one internal endpoint discovered: `/consumer/api/set-current-url?lang=` (analytics/session tracking, not data)

### Attempt 4: Internal API endpoint probing ❌
- Probed common patterns: `/api/search`, `/api/listings`, `/graphql`, `/v1/search`
- All returned empty or blocked responses

### Attempt 5: RSC Stream Extraction ✅ **SELECTED**
- The HTML contains `self.__next_f.push([1,"..."])` calls that stream React Server Components data
- By concatenating all push payloads and unescaping JSON, we get a ~1.2MB stream containing all property data
- Property data is encoded in RSC format with `$` prefix references for lazy values
- Two extraction methods tested:
  - **Stub objects** (line 27-68): Brace-matched JSON objects with `id`, `street`, `priceBold` - finds 40 properties per page, but `images` field contains `$` references instead of URLs
  - **Resolved objects** (line 69-120): Scans for `"images":["http` then finds enclosing `{` by scanning backward 2000 chars - extracts the complete resolved object including actual image URL arrays, agent info, AVM data, etc.

## Decision Matrix

| Candidate | Header profile | Status/body | Fields | Pagination | Decision |
|---|---|---|---:|---:|---|---|
| RSC stub objects | Chrome standard | 200 / 2MB HTML | 25 property fields | `_page_N` in URL | fallback |
| RSC resolved objects | Chrome standard | 200 / 2MB HTML | 40+ fields incl. images, agents, AVM | `_page_N` in URL | **selected** |
| URLScan.io API discovery | iOS Safari mobile | blocked (403) | 0 | N/A | rejected |
| `_next/data/` JSON | Chrome standard | 404 | 0 | N/A | rejected |
| `__NEXT_DATA__` | Chrome standard | not present | 0 | N/A | rejected |
| `/consumer/api/set-current-url` | Chrome standard | 200 | analytics only | N/A | rejected |

## Technical Details

### RSC Stream Format
```
self.__next_f.push([1,"encoded-payload"]);
```
- Each push call contains a JSON-escaped string chunk (~2KB each)
- Chunks must be unescaped and concatenated to form the full RSC stream
- Stream entries have the format: `ID:value` where `ID` is a hex counter and `value` is JSON
- Property objects appear at two levels:
  1. Stub: `{"id":2486812,"images":"$",...}` (early in stream, `images` is a lazy `$` reference)
  2. Resolved: `{"id":2486812,"images":["https://s.oneroof.co.nz/image/..."],...}` (final payloads, `images` is actual URL array)

### Extraction Method
1. Extract all `self.__next_f.push()` payloads via regex: `push\(\[1,"((?:\\.|[^"\\])*)"\]\)`
2. Unescape JSON sequences: `\n` -> newline, `\t` -> tab, `\"` -> quote, `\\` -> backslash
3. Join all payloads into single stream
4. Scan for `"images":["http` to find resolved property data
5. Walk backward up to 2000 chars, find last `{` - this is the property object start
6. Walk forward with brace-depth tracking to find matching `}`
7. Parse JSON and extract all fields

### Pagination
- URL pattern: `_page_N` suffix (e.g., `region_auckland-35_page_1`)
- Increment N while properties are found and results_wanted/max_pages not exceeded
- Base URL derived by stripping `_page_N` suffix

### Headers Used
```
User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (Chrome-based)
accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8
accept-language: en-US,en;q=0.9
```

No special headers or cookies required. Impit handles browser TLS fingerprinting automatically.

### Anti-Bot Protection
- Cloudflare CDN detected (waf.cloudflare.com)
- No CAPTCHA or challenge page encountered with standard Chrome impersonation via Impit
- Residential proxies recommended for high-volume extraction on Apify platform

### Data Fields Available

Core: `id`, `uid`, `url`, `street`, `suburb`, `district`, `region`, `priceBold`, `priceLight`, `priceMethod`, `bedrooms`, `bathrooms`, `carspaces`, `landarea`, `floorarea`, `category`, `type`, `code`, `lat`, `lng`

Images: `images` (array of URLs), `imageTagTidy` (categorized by room), `floorPlanImages`

Agent: `agents` (name, phone, icon), `office` (name, icon, heroPic)

Listing: `openHomes` (times), `auction` (start, end, address), `rv`, `buildingAge`, `status`, `listingDate`, `teaser`, `brief`

AVM: `avm.avm`, `avm.low`, `avm.high`, `avm.confidenceScore`

Total: 40+ unique fields per property

### Implementation
- File: `src/main.js`
- HTTP client: `impit` v0.14+ with Chrome browser impersonation
- RSC extraction: lines 15-25 (payload extraction), 27-68 (stub objects), 69-120 (resolved objects)
- Field mapping: lines 122-197
- Pagination: lines 231-276
