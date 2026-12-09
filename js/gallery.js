function formatFileSize(bytes) {
    if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return "—";
    if (bytes < 1000) return `${bytes} B`;
    if (bytes < 1000 * 1000) return `${(bytes / 1000).toFixed(2)} kB`;
    return `${(bytes / (1000 * 1000)).toFixed(2)} MB`;
}

async function getFileSize(url) {
    if (location.protocol === "file:") {
        return undefined;
    }

    try {
        const headResponse = await fetch(url, { method: "HEAD", cache: "no-store" });
        const contentLength = headResponse.headers.get("content-length");

        if (headResponse.ok && contentLength) {
            return Number(contentLength);
        }

        const response = await fetch(url, { cache: "no-store" });
        return response.ok ? (await response.blob()).size : undefined;
    } catch {
        return undefined;
    }
}

const sizePromises = new Map();
function fileSizeOf(url) {
    if (!sizePromises.has(url)) sizePromises.set(url, getFileSize(url));
    return sizePromises.get(url);
}

/* Card fallback (no-JS): file sizes under each card, as before. */
document.querySelectorAll(".card").forEach(async (card) => {
    const image = card.querySelector("img");
    const info = card.querySelector(".info");
    if (!image || !info) return;
    const sizeLabel = document.createElement("span");
    sizeLabel.className = "file-size";
    sizeLabel.textContent = "Reading file size...";
    info.append(sizeLabel);
    const size = await fileSizeOf(image.src);
    sizeLabel.textContent = size === undefined ? "Size unavailable" : formatFileSize(size);
});

/* HDR page toggle (unchanged). */
const hdrToggle = document.querySelector("#hdr-toggle");
const hdrSection = document.querySelector("#hdr-showcase");
const hdrToggleState = document.querySelector("#hdr-toggle-state");

if (hdrToggle && hdrSection && hdrToggleState) {
    const updateHdrMode = () => {
        const enabled = hdrToggle.checked;
        hdrSection.style.setProperty("dynamic-range-limit", enabled ? "no-limit" : "standard");
        hdrToggleState.textContent = enabled ? "ON" : "OFF";
    };

    hdrToggle.addEventListener("change", updateHdrMode);
    updateHdrMode();
}

/* Minimal comparison studio: thumbnail tabs (top in portrait, left
   in landscape), one aligned wipe stage, and a range slider. Sizes
   are shown on the thumbs. Nothing else. */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function buildCompare(grid) {
    const candidates = [...grid.querySelectorAll(":scope > .card")]
        .map((card) => {
            const img = card.querySelector("img");
            if (!img) return null;
            return {
                title: card.querySelector(".card-title")?.textContent.trim() || img.alt || "Image",
                src: img.getAttribute("src"),
                absSrc: img.src,
                alt: img.alt || "",
                img,
                width: 0,
                height: 0,
                size: undefined, // undefined = unknown/loading
                sizeKnown: false,
                broken: false,
                alphaText: null, // Alpha page only: "128" or "0-255" range
            };
        })
        .filter(Boolean);

    if (candidates.length < 2) return;

    const isAlphaPage = /alpha/i.test(location.pathname);

    const root = document.createElement("div");
    root.className = "compare";
    root.innerHTML = `
        <div class="cmp-strip" role="group" aria-label="Select comparison image B"></div>
        <div class="cmp-main">
            <div class="cmp-stage-wrap">
                <div class="cmp-stage" aria-label="Comparison stage">
                    <img class="cmp-layer cmp-base" alt="">
                    <img class="cmp-layer cmp-top" alt="">
                    <div class="cmp-handle" aria-hidden="true"><span class="cmp-grip"></span></div>
                    <div class="cmp-tag tag-a"></div>
                    <div class="cmp-tag tag-b"></div>
                </div>
            </div>
            ${isAlphaPage ? `<div class="cmp-controls" role="group" aria-label="Composite background">
                <div class="cmp-seg">
                    <button type="button" data-bg-value="checker" aria-pressed="true">Checker</button>
                    <button type="button" data-bg-value="white" aria-pressed="false">White</button>
                    <button type="button" data-bg-value="black" aria-pressed="false">Black</button>
                </div>
            </div>` : ""}
        <input class="cmp-slider" type="range" min="0" max="100" step="0.1" value="50"
               aria-label="Divider position (percent)">
        </div>`;

    const stage = root.querySelector(".cmp-stage");
    if (isAlphaPage) {
        stage.classList.add("has-checker");
        stage.dataset.bg = "checker";
        root.querySelectorAll("[data-bg-value]").forEach((btn) =>
            btn.addEventListener("click", () => {
                stage.dataset.bg = btn.dataset.bgValue;
                root.querySelectorAll("[data-bg-value]").forEach((b) =>
                    b.setAttribute("aria-pressed", String(b === btn)));
            }));
    }
    const baseImg = root.querySelector(".cmp-base");
    const topImg = root.querySelector(".cmp-top");
    const tagA = root.querySelector(".tag-a");
    const tagB = root.querySelector(".tag-b");
    const handle = root.querySelector(".cmp-handle");
    const slider = root.querySelector(".cmp-slider");
    const strip = root.querySelector(".cmp-strip");

    const state = { a: 0, b: 1, pos: 50 };

    /* ---- thumbnail tabs ---- */

    const thumbEls = candidates.map((c, i) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "cmp-thumb";
        item.title = `${c.title}: click to display it (click the current A to swap)`;
        item.innerHTML = `
            <span class="cmp-thumb-img"><img src="${c.src}" alt="" loading="lazy"></span>
            <span class="cmp-thumb-text">
                <span class="cmp-thumb-name">${c.title}</span>
                <span class="cmp-thumb-dims" hidden></span>
                <span class="cmp-thumb-size">Loading…</span>
                <span class="cmp-thumb-bar"><i></i></span>
            </span>
            <span class="cmp-thumb-role" hidden></span>`;
        item.addEventListener("click", () => pick(i));
        strip.append(item);
        return item;
    });

    /* ---- candidate metadata: dimensions + file size ---- */

    /* Wipe comparison only makes sense for pixel-aligned pairs (same
       source, same dimensions). Different-sized pairs — e.g. the HDR
       page's unrelated samples — are shown full-frame, no slider. */
    function isComparable() {
        const a = candidates[state.a], b = candidates[state.b];
        if (!a.width || !b.width) return true; // unknown yet: assume aligned
        return a.width === b.width && a.height === b.height;
    }

    function renderMeta() {
        const comparable = isComparable();
        stage.dataset.comparable = String(comparable);
        slider.hidden = !comparable;
        handle.hidden = !comparable;

        const a = candidates[state.a], b = candidates[state.b];
        const relText = (c) => {
            if (!comparable || c === a || c.size === undefined || !a.size) return "";
            const pct = Math.round((1 - c.size / a.size) * 100);
            return pct >= 0 ? `−${pct}%` : `+${-pct}%`;
        };

        const maxSize = Math.max(0, ...candidates.map((c) => c.size || 0));
        candidates.forEach((c, i) => {
            const el = thumbEls[i];
            el.classList.toggle("is-a", comparable && i === state.a);
            el.classList.toggle("is-b", i === state.b);
            const role = el.querySelector(".cmp-thumb-role");
            role.hidden = !(i === state.b || (comparable && i === state.a));
            if (!role.hidden) {
                role.textContent = i === state.a ? "Ref A" : comparable ? "Compare B" : "Showing";
            }

            // Three fixed text lines: name / dimensions / size.
            // Each line is nowrap (ellipsis only), never mid-word wrapped.
            const dimsEl = el.querySelector(".cmp-thumb-dims");
            const sizeEl = el.querySelector(".cmp-thumb-size");
            dimsEl.hidden = !c.width && !c.broken;
            dimsEl.textContent = c.broken
                ? "Load failed"
                : c.width
                    ? `${c.width}×${c.height}${c.alphaText ? ` · α ${c.alphaText}` : ""}`
                    : "";
            sizeEl.hidden = c.broken;
            sizeEl.textContent = c.size !== undefined
                ? `${formatFileSize(c.size)}${relText(c) ? ` · ${relText(c)}` : ""}`
                : c.sizeKnown ? "Size unavailable" : "Loading size…";
            el.querySelector(".cmp-thumb-bar i").style.width =
                c.size && maxSize ? `${Math.max(3, Math.round((c.size / maxSize) * 100))}%` : "0%";
        });

        const tag = (c, label) =>
            `${label ? `${label} · ` : ""}${c.title}${c.size !== undefined ? ` · ${formatFileSize(c.size)}` : ""}`;
        tagA.hidden = !comparable;
        tagA.textContent = tag(a, "A");
        tagB.textContent = comparable ? tag(b, "B") : tag(b, "");
    }

    const recordDims = (c, img) => {
        if (img.naturalWidth) { c.width = img.naturalWidth; c.height = img.naturalHeight; }
    };

    // Alpha page only: read the actual alpha values (min/max) once.
    async function readAlpha(c) {
        try {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.src = c.absSrc;
            await img.decode();
            const cv = document.createElement("canvas");
            cv.width = img.naturalWidth;
            cv.height = img.naturalHeight;
            const ctx = cv.getContext("2d", { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
            let mn = 255, mx = 0;
            for (let i = 3; i < data.length; i += 4) {
                mn = Math.min(mn, data[i]);
                mx = Math.max(mx, data[i]);
            }
            return mn === mx ? `${mn}` : `${mn}–${mx}`;
        } catch {
            return null;
        }
    }

    candidates.forEach((c) => {
        const note = () => { recordDims(c, c.img); renderMeta(); };
        // Error may already have fired before this deferred script ran.
        if (c.img.complete && !c.img.naturalWidth) c.broken = true;
        if (c.img.naturalWidth) note();
        else {
            c.img.addEventListener("load", note, { once: true });
            c.img.addEventListener("error", () => { c.broken = true; renderMeta(); }, { once: true });
        }
        fileSizeOf(c.absSrc).then((size) => { c.size = size; c.sizeKnown = true; renderMeta(); });
        if (isAlphaPage) {
            readAlpha(c).then((text) => { if (text) { c.alphaText = text; renderMeta(); } });
        }
    });

    /* ---- stage: two layers, one wipe ---- */

    function adoptAspect() {
        // Aligned pairs share A's ratio; single-frame display follows B.
        const a = candidates[state.a], b = candidates[state.b];
        const comparable = isComparable();
        const ref = comparable ? (a.width ? a : b) : b;
        if (ref.width && ref.height) {
            root.style.setProperty("--cmp-ar", (ref.width / ref.height).toFixed(4));
        }
        // --cmp-nw caps the stage at native pixel width: never upscale
        // a real image (interpolation would invent pixels); shrinking
        // to fit the available box is the only scaling allowed. For an
        // aligned pair, cap by whichever side's size is known.
        const cap = comparable
            ? Math.min(...[a.width, b.width].filter((w) => w > 0))
            : b.width;
        if (Number.isFinite(cap) && cap > 0) {
            root.style.setProperty("--cmp-nw", `${cap}px`);
        }
    }
    const onStageLoad = (imgEl, getCandidate) => () => {
        recordDims(getCandidate(), imgEl);
        adoptAspect();
        renderMeta();
    };
    baseImg.addEventListener("load", onStageLoad(baseImg, () => candidates[state.a]));
    topImg.addEventListener("load", onStageLoad(topImg, () => candidates[state.b]));

    function applyPos() {
        stage.style.setProperty("--pos", `${state.pos}%`);
        slider.value = state.pos;
    }

    function setPosFromClientX(clientX) {
        const rect = stage.getBoundingClientRect();
        state.pos = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
        applyPos();
    }

    let dragging = false;
    stage.addEventListener("pointerdown", (e) => {
        if (!isComparable()) return;
        if (e.button !== undefined && e.button !== 0) return;
        dragging = true;
        try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic/released pointer */ }
        setPosFromClientX(e.clientX);
    });
    stage.addEventListener("pointermove", (e) => {
        if (dragging) setPosFromClientX(e.clientX);
    });
    ["pointerup", "pointercancel"].forEach((ev) =>
        stage.addEventListener(ev, () => { dragging = false; }));

    /* The slider track always matches the stage (image) width exactly,
       following it through orientation / viewport resizes. */
    new ResizeObserver(() => {
        slider.style.width = `${stage.offsetWidth}px`;
    }).observe(stage);

    slider.addEventListener("input", () => {
        state.pos = Number(slider.value);
        applyPos();
    });

    /* ---- selection ---- */

    function sync() {
        const a = candidates[state.a], b = candidates[state.b];
        baseImg.src = a.src; baseImg.alt = a.alt;
        topImg.src = b.src; topImg.alt = b.alt;
        adoptAspect();
        renderMeta();
    }

    function pick(i) {
        if (i === state.a) [state.a, state.b] = [state.b, state.a];
        else state.b = i;
        sync();
    }

    grid.classList.add("cmp-original-hidden");
    grid.parentElement.insertBefore(root, grid);

    applyPos();
    sync();
}

document.querySelectorAll(".grid").forEach(buildCompare);
