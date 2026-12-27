import htmx, {
    type HtmxBeforeSwapDetails,
    type HtmxResponseInfo,
} from "htmx.org";
import { type BufferedNext, initNextFrameBuffer } from "./next-frame";
import {
    isSwapDeferred,
    prepareSwipeFrame,
    swapFrameResponse,
} from "./preload";
import {
    assetRequestStarted,
    isPollingPausedByUser,
    pausePolling,
    resumePolling,
} from "./polling";
import { initSwipe } from "./swipe";

interface KioskRequestHooks {
    isRequestInFlight: () => boolean;
    isAssetRequestPath: (path: string) => boolean;
    releaseRequestLock: () => void;
    restartPollingAfterDeferredSwap: (path: string) => void;
    recordRequestStatus: (path: string, successful: boolean) => void;
}

export function initSwipeNavigation(
    kiosk: HTMLElement | null,
    disableNavigation: boolean,
    hooks: KioskRequestHooks,
) {
    const stage = document.getElementById("navigation-interaction-area");
    if (!kiosk || !stage || disableNavigation) return;

    const nextFrame = initNextFrameBuffer(kiosk);
    let issuingSwipeRequest = false;
    let swipeRequest = false;
    const swipe = initSwipe(
        kiosk,
        stage,
        () => {
            if (hooks.isRequestInFlight()) return false;
            pausePolling(false);
            return true;
        },
        () => {
            if (!isPollingPausedByUser()) resumePolling();
        },
        requestSwipe,
        nextFrame.preview,
    );

    function requestSwipe(direction: -1 | 1): void {
        const source =
            direction === 1
                ? kiosk
                : document.getElementById(
                      "navigation-interaction-area--previous-asset",
                  );
        const path = source?.getAttribute("hx-post");
        if (!source || !path || !kiosk) {
            swipe.failed();
            return;
        }

        issuingSwipeRequest = true;
        const request = htmx.ajax("post", path, { source, target: kiosk });
        issuingSwipeRequest = false;
        void request.catch(() => {
            if (swipeRequest) finishFailedSwipe();
        });
        if (!swipeRequest) swipe.failed();
    }

    function finishFailedSwipe(): void {
        swipeRequest = false;
        hooks.releaseRequestLock();
        swipe.failed();
    }

    async function animateSwipeResponse(
        detail: HtmxBeforeSwapDetails,
        frame: Awaited<ReturnType<typeof prepareSwipeFrame>>,
    ): Promise<boolean> {
        if (frame.failed) {
            finishFailedSwipe();
            return false;
        }
        await swipe.animateTo(frame.preview);
        detail.swapOverride = "innerHTML";
        return true;
    }

    async function applyBufferedNext(
        pending: BufferedNext,
        source: Element,
        path: string,
    ): Promise<void> {
        const { response, successful } = await pending;
        hooks.recordRequestStatus(path, successful);
        if (!response) {
            if (swipeRequest) finishFailedSwipe();
            else {
                hooks.releaseRequestLock();
                hooks.restartPollingAfterDeferredSwap(path);
            }
            return;
        }
        const { detail, frame } = response;
        swipe.remember();
        if (swipeRequest && !(await animateSwipeResponse(detail, frame)))
            return;
        swapFrameResponse(detail, source, detail.serverResponse);
        hooks.restartPollingAfterDeferredSwap(path);
    }

    htmx.on("htmx:beforeSwap", (event: Event) => {
        const { detail } = event as CustomEvent<HtmxBeforeSwapDetails>;
        if (detail.target === kiosk && detail.shouldSwap && !detail.isError) {
            swipe.remember();
        }
    });

    return {
        blocksRequest: () => swipe.isBusy() && !issuingSwipeRequest,
        hasSwipeRequest: () => swipeRequest,

        isBackground(event: Event): boolean {
            return nextFrame.isBackground(
                (event as CustomEvent<HtmxResponseInfo>).detail,
            );
        },

        onFrameSwapped(frame: HTMLElement, messageShown: boolean): void {
            swipe.swapped(frame);
            if (!messageShown) queueMicrotask(nextFrame.warm);
        },

        onRequestLocked(event: Event, path: string): void {
            swipeRequest = issuingSwipeRequest;
            const buffered = nextFrame.take(path);
            if (buffered && event.target instanceof Element) {
                event.preventDefault();
                assetRequestStarted();
                void applyBufferedNext(buffered, event.target, path);
            }
        },

        handleAfterRequest(path: string, xhr?: XMLHttpRequest): boolean {
            if (!swipeRequest || !hooks.isAssetRequestPath(path)) return false;
            if (!isSwapDeferred(xhr)) finishFailedSwipe();
            return true;
        },

        animateResponse(detail: HtmxBeforeSwapDetails, html: string) {
            if (
                detail.target === kiosk &&
                swipeRequest &&
                swipe.isNavigating()
            ) {
                return prepareSwipeFrame(html).then((frame) =>
                    animateSwipeResponse(detail, frame),
                );
            }
        },

        completeRequest(path: string): boolean {
            if (!swipeRequest || !hooks.isAssetRequestPath(path)) return false;
            swipeRequest = false;
            hooks.releaseRequestLock();
            return true;
        },
    };
}
