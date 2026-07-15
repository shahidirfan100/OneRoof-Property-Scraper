import { Actor, Dataset, log } from 'apify';
import { Impit } from 'impit';

await Actor.init();

function getPageNum(url) {
    const m = url.match(/_page_(\d+)/i);
    return m ? parseInt(m[1], 10) : 1;
}

function stripPageSuffix(url) {
    return url.replace(/_page_\d+/i, '');
}

function extractRscPayloads(html) {
    const payloads = [];
    const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        let s = m[1];
        s = s.replace(/\\(.)/g, (_, c) => {
            if (c === 'n') return '\n';
            if (c === 't') return '\t';
            if (c === 'r') return '\r';
            return c;
        });
        payloads.push(s);
    }
    return payloads.join('');
}

function extractPropertyStubs(text) {
    const results = [];
    const seen = new Set();
    const len = text.length;
    let i = 0;

    while (i < len) {
        if (text[i] !== '{') { i++; continue; }
        let depth = 0;
        let inStr = false;
        let escape = false;
        let j = i;

        while (j < len) {
            const ch = text[j];
            if (escape) { escape = false; j++; continue; }
            if (ch === '\\' && inStr) { escape = true; j++; continue; }
            if (ch === '"') { inStr = !inStr; j++; continue; }
            if (!inStr) {
                if (ch === '{') depth++;
                if (ch === '}') { depth--; if (depth === 0) { j++; break; } }
            }
            j++;
        }

        if (depth === 0) {
            const raw = text.slice(i, j);
            try {
                const obj = JSON.parse(raw);
                if (obj && typeof obj === 'object' && !Array.isArray(obj) && 'id' in obj && 'street' in obj && 'priceBold' in obj) {
                    const key = obj.id;
                    if (!seen.has(key)) {
                        seen.add(key);
                        results.push(obj);
                    }
                }
            } catch { /* not a valid property object */ }
        }
        i = j;
    }
    return results;
}

function extractResolvedObjects(stream) {
    const results = [];
    const seenIds = new Set();
    let searchPos = 0;

    while (true) {
        const imgStart = stream.indexOf('"images":["http', searchPos);
        if (imgStart === -1) break;

        const searchBack = Math.max(0, imgStart - 2000);
        const before = stream.slice(searchBack, imgStart);
        const lastBrace = before.lastIndexOf('{');

        if (lastBrace >= 0) {
            const objStart = searchBack + lastBrace;
            let fwdPos = objStart;
            let depth = 0;
            let inStr = false;
            let escape = false;

            while (fwdPos < stream.length) {
                const ch = stream[fwdPos];
                if (escape) { escape = false; fwdPos++; continue; }
                if (ch === '\\' && inStr) { escape = true; fwdPos++; continue; }
                if (ch === '"') inStr = !inStr;
                if (!inStr) {
                    if (ch === '{') depth++;
                    if (ch === '}') { depth--; if (depth === 0) break; }
                }
                fwdPos++;
            }

            if (depth === 0) {
                try {
                    const obj = JSON.parse(stream.slice(objStart, fwdPos + 1));
                    if (obj && typeof obj === 'object' && 'id' in obj
                        && Array.isArray(obj.images) && obj.images.length > 0
                        && typeof obj.images[0] === 'string' && obj.images[0].startsWith('http')) {
                        if (!seenIds.has(obj.id)) {
                            seenIds.add(obj.id);
                            results.push(obj);
                        }
                    }
                } catch { /* not a valid resolved object */ }
            }
        }

        searchPos = imgStart + 1;
    }
    return results;
}

function mapProperty(raw) {
    const item = {};
    item.id = raw.id;
    item.uid = raw.uid;
    if (raw.shareLink) item.url = raw.shareLink;

    if (raw.publishAddress !== false) {
        const parts = [raw.street, raw.suburb, raw.district, raw.region].filter(Boolean);
        item.address = parts.join(', ') || null;
    }
    if (raw.street) item.street = raw.street;
    if (raw.suburb) item.suburb = raw.suburb;
    if (raw.district) item.district = raw.district;
    if (raw.region) item.region = raw.region;

    if (raw.priceBold) item.price_display = raw.priceBold;
    if (raw.priceLight) item.price_detail = raw.priceLight;
    if (raw.priceMethod != null) item.price_method = raw.priceMethod;

    if (raw.bedrooms != null) item.bedrooms = raw.bedrooms;
    if (raw.bathrooms != null) item.bathrooms = raw.bathrooms;
    if (raw.carspaces != null) item.carspaces = raw.carspaces;
    if (raw.landarea != null) item.land_area_sqm = raw.landarea;
    if (raw.floorarea != null) item.floor_area_sqm = raw.floorarea;

    if (raw.category) item.property_type = raw.category;
    if (raw.type) item.listing_type = raw.type;
    if (raw.code) item.listing_ref = raw.code;

    if (raw.lat != null) item.latitude = raw.lat;
    if (raw.lng != null) item.longitude = raw.lng;

    if (Array.isArray(raw.images) && raw.images.length) {
        const realImages = raw.images.filter(u => typeof u === 'string' && u.startsWith('http'));
        if (realImages.length) {
            item.main_image = realImages[0];
            item.images_count = realImages.length;
        }
    }

    if (Array.isArray(raw.imageTagTidy) && raw.imageTagTidy.length) {
        const seenCatUrls = new Set();
        item.image_categories = raw.imageTagTidy.map(cat => ({
            label: cat.label,
            images: (cat.images || []).filter(u => {
                if (!u.startsWith('http')) return false;
                if (seenCatUrls.has(u)) return false;
                seenCatUrls.add(u);
                return true;
            }),
        })).filter(cat => cat.images.length > 0);
    }

    if (Array.isArray(raw.floorPlanImages) && raw.floorPlanImages.length) {
        item.floor_plan_images = raw.floorPlanImages;
    }

    if (raw.agents && raw.agents.length) {
        item.agent_name = raw.agents[0].name;
        item.agent_phone = raw.agents[0].phoneNumber;
        if (raw.agents[0].icon) item.agent_image = raw.agents[0].icon;
    }
    if (raw.office && raw.office.name) {
        item.office_name = raw.office.name;
        if (raw.office.icon) item.office_logo = raw.office.icon;
    }

    if (raw.openHomes && raw.openHomes.times && raw.openHomes.times.length) {
        item.open_homes = raw.openHomes.times.map(t => ({
            start: t.start,
            end: t.end,
        }));
    }

    if (raw.auction && raw.auction.start) {
        item.auction_start = raw.auction.start;
        item.auction_end = raw.auction.end;
        if (raw.auction.auctionAddress) item.auction_address = raw.auction.auctionAddress;
    }

    if (raw.rv) item.rv = raw.rv;
    if (raw.buildingAge) item.building_age = raw.buildingAge;
    if (raw.status != null) item.status = raw.status;
    if (raw.listingDate) item.listing_date = raw.listingDate;
    if (raw.teaser) item.teaser = raw.teaser;
    if (raw.brief) item.brief = raw.brief;

    if (raw.avm) {
        if (raw.avm.avm) item.avm_value = raw.avm.avm;
        if (raw.avm.low) item.avm_low = raw.avm.low;
        if (raw.avm.high) item.avm_high = raw.avm.high;
        if (raw.avm.confidenceScore) item.avm_confidence = raw.avm.confidenceScore;
    }

    return item;
}

function deduplicate(items) {
    const seen = new Set();
    return items.filter(item => {
        const key = item.id || item.uid || item.url;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function main() {
    const input = (await Actor.getInput()) || {};
    const {
        startUrl = 'https://www.oneroof.co.nz/search/houses-for-sale/region_all-new-zealand-1_page_1',
        results_wanted = 20,
        max_pages = 10,
        proxyConfiguration,
    } = input;

    const isApifyCloud = Actor.isAtHome();
    let proxyUrl;
    if (proxyConfiguration?.useApifyProxy && isApifyCloud) {
        const proxyConf = await Actor.createProxyConfiguration({ ...proxyConfiguration });
        proxyUrl = await proxyConf.newUrl();
    }

    const client = new Impit({
        browser: 'chrome',
        ignoreTlsErrors: true,
        ...(proxyUrl && { proxyUrl }),
    });

    const baseUrl = stripPageSuffix(startUrl);
    let page = getPageNum(startUrl);
    let saved = 0;

    while (saved < results_wanted && page <= max_pages) {
        const url = `${baseUrl}_page_${page}`;
        log.info(`Fetching page ${page}`);

        try {
            const response = await client.fetch(url);
            if (!response.ok) {
                log.warning(`HTTP ${response.status} on page ${page}, stopping`);
                break;
            }

            const html = await response.text();
            const stream = extractRscPayloads(html);
            const stubs = extractPropertyStubs(stream);
            const resolved = extractResolvedObjects(stream);

            if (stubs.length === 0) {
                log.info('No properties found on this page, ending pagination');
                break;
            }

            const resolvedMap = {};
            for (const r of resolved) resolvedMap[r.id] = r;

            const merged = stubs.map(s => {
                const res = resolvedMap[s.id];
                return res ? { ...s, ...res, images: res.images || s.images } : s;
            });

            const mapped = merged.map(r => mapProperty(r));
            const deduped = deduplicate(mapped);
            log.info(`Found ${deduped.length} properties on page ${page}`);

            for (const item of deduped) {
                if (saved >= results_wanted) break;
                await Dataset.pushData(item);
                saved++;
            }

            page++;
            await new Promise(r => { setTimeout(r, 500 + Math.random() * 1500); });
        } catch (err) {
            log.error(`Page ${page} failed: ${err.message}`);
            break;
        }
    }

    log.info(`Done. Saved ${saved} properties`);
    await Actor.exit();
}

await main().catch(err => { log.error(err.message); process.exit(1); });