import type { HtmxBeforeSwapDetails, HtmxSwapSpecification } from "htmx.org";
import htmx from "htmx.org";
import { makePreview } from "./swipe";

/**
 * Frame image preloading.
 *
 * Defers the htmx swap of any response that references /frame-image/ URLs
 * until those images have loaded and decoded, then performs the swap.
 */

const FRAME_IMAGE_PATTERN = /\/frame-image\/[0-9a-f]+/g;

// Maximum time to wait for images before swapping anyway.
const PRELOAD_TIMEOUT_MS = 15_000;

// The parts of htmx's internal API used here.
type HtmxInternalApi = {
    getSwapSpecification: (
        elt: Element,
        swapOverride?: string,
    ) => HtmxSwapSpecification;
    getClosestAttributeValue: (elt: Element, name: string) => string | null;
};

let api: HtmxInternalApi | null = null;
const deferred = new WeakSet<XMLHttpRequest>();

/**
 * Loads and decodes every URL. Resolves with the image elements once all have
 * decoded or failed, or once the timeout passes.
 */
async function preloadAll(
    urls: string[],
    preview?: HTMLElement,
): Promise<HTMLImageElement[]> {
    const images = urls.map((url) => {
        const img = new Image();
        img.decoding = "async";
        img.src = url;
        return img;
    });

    if (preview) images.push(...preview.querySelectorAll("img"));

    const decoded = Promise.all(
        images.map((img) => img.decode().catch(() => undefined)),
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PRELOAD_TIMEOUT_MS);
    });

    return Promise.race([decoded, timeout]).then(() => {
        clearTimeout(timer);
        return images;
    });
}

export async function prepareSwipeFrame(html: string) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const frame = template.content.querySelector<HTMLElement>(".frame");
    const preview = makePreview(frame);
    const images = await preloadAll([], preview);
    const failed =
        !frame ||
        frame.classList.contains("frame-error") ||
        images.some((image) => !image.complete || image.naturalWidth === 0);
    return { preview: failed ? undefined : preview, failed };
}

/**
 * Performs a swap that was cancelled in htmx:beforeSwap, with the swap
 * specification, target and event info htmx would have used. History
 * updates and hx-select are not handled.
 */
export function swapFrameResponse(
    detail: HtmxBeforeSwapDetails,
    requestElt: Element,
    html: string,
): void {
    if (!api) return;
    const swapSpec = api.getSwapSpecification(requestElt, detail.swapOverride);
    if (!("ignoreTitle" in swapSpec)) {
        swapSpec.ignoreTitle = detail.ignoreTitle;
    }

    // Set as htmx does after beforeSwap.
    detail.successful = true;
    detail.failed = false;

    detail.target.classList.add(htmx.config.swappingClass);

    htmx.swap(detail.target, html, swapSpec, {
        eventInfo: detail,
        anchor: detail.pathInfo.anchor,
        contextElement: requestElt,
    });
}

/**
 * Returns whether the swap for this request was deferred by the preloader.
 */
export function isSwapDeferred(xhr: XMLHttpRequest | undefined): boolean {
    return xhr !== undefined && deferred.has(xhr);
}

/**
 * Registers the htmx:beforeSwap handler that defers swaps until frame images
 * are preloaded.
 *
 * @param onSwapped Called with the request path after a deferred swap.
 */
export function initFramePreload(
    onSwapped: (requestPath: string) => void,
    animateSwipe: (
        detail: HtmxBeforeSwapDetails,
        html: string,
    ) => Promise<boolean> | undefined,
) {
    // Defining an extension gives access to htmx's internal API.
    htmx.defineExtension("kiosk-frame-preload", {
        init: (internalApi: HtmxInternalApi) => {
            api = internalApi;
        },
    });

    htmx.on("htmx:beforeSwap", (event: Event) => {
        const detail = (event as CustomEvent<HtmxBeforeSwapDetails>).detail;
        const requestElt = detail.requestConfig?.elt;

        if (!api || !requestElt || !detail.shouldSwap || detail.isError) {
            return;
        }

        const html = detail.serverResponse;
        if (typeof html !== "string") return;

        // Requests using features performSwap doesn't handle swap normally.
        if (
            detail.selectOverride ||
            detail.select ||
            api.getClosestAttributeValue(requestElt, "hx-select") ||
            api.getClosestAttributeValue(requestElt, "hx-select-oob") ||
            api.getClosestAttributeValue(requestElt, "hx-push-url") ||
            api.getClosestAttributeValue(requestElt, "hx-replace-url")
        ) {
            return;
        }

        const animation = animateSwipe(detail, html);
        const urls = [...new Set(html.match(FRAME_IMAGE_PATTERN) ?? [])];
        if (urls.length === 0 && !animation) return;

        detail.shouldSwap = false;
        deferred.add(detail.xhr);

        if (animation) {
            void animation.then((ready) => {
                if (!ready) return;
                swapFrameResponse(detail, requestElt, html);
                onSwapped(detail.pathInfo.requestPath);
            });
            return;
        }

        // Keep the preloaded images referenced until the swap has run.
        void preloadAll(urls).then((images) => {
            swapFrameResponse(detail, requestElt, html);
            onSwapped(detail.pathInfo.requestPath);
            void images;
        });
    });
}
