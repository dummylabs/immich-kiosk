import htmx, {
    type HtmxBeforeSwapDetails,
    type HtmxResponseInfo,
} from "htmx.org";
import { prepareSwipeFrame } from "./preload";
import { historyEntries } from "./swipe";

type PreparedFrame = Awaited<ReturnType<typeof prepareSwipeFrame>>;
type BufferedResponse = { detail: HtmxBeforeSwapDetails; frame: PreparedFrame };
export type BufferedNext = Promise<{
    response?: BufferedResponse;
    successful: boolean;
}>;

export function initNextFrameBuffer(kiosk: HTMLElement) {
    // Use a separate HTMX source so the warm request never occupies the
    // foreground trigger queue. Parameters and headers come from the page.
    const source = document.createElement("span");
    source.hidden = true;
    kiosk.after(source);
    let requesting = false;
    let slot:
        | {
              key: string;
              ready: BufferedNext;
              preview?: HTMLElement;
              refresh: boolean;
          }
        | undefined;

    function key() {
        return JSON.stringify([innerWidth, innerHeight, historyEntries()]);
    }

    return {
        isBackground: (response: HtmxResponseInfo) =>
            response.requestConfig?.elt === source,

        warm() {
            const path = kiosk.getAttribute("hx-post");
            const history = historyEntries();
            // History already gives us a forward neighbor when going back.
            // Retain the prepared successor of the tip while visiting it.
            if (
                requesting ||
                navigator.maxTouchPoints === 0 ||
                path !== "/asset/new" ||
                !history[history.length - 1]?.startsWith("*")
            )
                return;
            const currentKey = key();
            if (slot?.key === currentKey) return;

            let accept: (result: Awaited<BufferedNext>) => void = () => {};
            const entry = {
                key: currentKey,
                ready: new Promise<Awaited<BufferedNext>>((resolve) => {
                    accept = resolve;
                }),
                preview: undefined as HTMLElement | undefined,
                refresh: false,
            };
            slot = entry;
            requesting = true;
            let responseStarted = false;
            void htmx
                .ajax("post", path, {
                    source,
                    target: kiosk,
                    handler: (_source, response) => {
                        responseStarted = true;
                        const { xhr } = response;
                        entry.refresh =
                            xhr.getResponseHeader("HX-Refresh") === "true";
                        if (xhr.status !== 200 || entry.refresh) {
                            accept({
                                successful:
                                    xhr.status >= 200 && xhr.status < 300,
                            });
                            return;
                        }
                        const html = xhr.responseText;
                        void prepareSwipeFrame(html)
                            .then((frame) => {
                                entry.preview = frame.preview;
                                accept({
                                    successful: true,
                                    response: {
                                        detail: {
                                            ...response,
                                            serverResponse: html,
                                            shouldSwap: true,
                                            isError: false,
                                            ignoreTitle:
                                                htmx.config.ignoreTitle,
                                            selectOverride: "",
                                            swapOverride: "",
                                        },
                                        frame,
                                    },
                                });
                            })
                            .catch(() => accept({ successful: false }));
                    },
                })
                .then(() => {
                    // A cancelled HTMX trigger doesn't call the response handler.
                    // A real response reaches the handler before this promise.
                    if (!responseStarted) accept({ successful: false });
                })
                .catch(() => accept({ successful: false }))
                .then(() => {
                    requesting = false;
                });
        },

        preview() {
            return slot?.key === key() ? slot?.preview : undefined;
        },

        take(path: string) {
            if (path !== "/asset/new" || !slot || slot.key !== key()) return;
            const entry = slot;
            slot = undefined;
            return entry.ready.then((response) => {
                if (entry.refresh) location.reload();
                return response;
            });
        },
    };
}
