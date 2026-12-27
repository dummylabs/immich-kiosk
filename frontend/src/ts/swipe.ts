type Direction = -1 | 1;

interface Gesture {
    id: number;
    x: number;
    y: number;
    time: number;
    peak: number;
}

const sideAreas =
    "#navigation-interaction-area--previous-asset, #navigation-interaction-area--next-asset";

export function historyEntries(): string[] {
    return Array.from(
        document.querySelectorAll<HTMLInputElement>(".kiosk-history--entry"),
        (entry) => entry.value,
    );
}

export function canSwipeBack(): boolean {
    const history = historyEntries();
    return history.length >= 2 && !history[0].startsWith("*");
}

// Previews are visual only. Keep the actual response inert until its HTMX swap.
export function makePreview(
    source: HTMLElement | null,
): HTMLElement | undefined {
    if (
        !source?.querySelector("img") ||
        source.querySelector("video:not(.live-photo)")
    )
        return;
    const frame = document.importNode(source, true);
    for (const node of frame.querySelectorAll("script, video, [hx-get]"))
        node.remove();
    for (const node of frame.querySelectorAll("[id]"))
        node.removeAttribute("id");
    frame.classList.remove("swipe-outgoing", "htmx-added");
    frame.style.removeProperty("translate");
    frame.style.removeProperty("transition");
    frame.classList.add("swipe-preview");
    frame.inert = true;
    frame.setAttribute("aria-hidden", "true");
    return frame;
}

function isReady(frame: HTMLElement): boolean {
    return Array.from(frame.querySelectorAll("img")).every(
        (image) => image.complete && image.naturalWidth > 0,
    );
}

export function initSwipe(
    kiosk: HTMLElement,
    stage: HTMLElement,
    hold: () => boolean,
    cancel: () => void,
    navigate: (direction: Direction) => void,
    forwardPreview: () => HTMLElement | undefined,
) {
    const neighbors = new Map<string, HTMLElement>();
    let current: HTMLElement | null = null;
    let gesture: Gesture | undefined;
    let outgoing: HTMLElement | null = null;
    let preview: HTMLElement | undefined;
    let direction: Direction | undefined;
    let touchClick = false;
    let suppressClick = false;

    function slide(frame: HTMLElement, x: number, duration = 0) {
        frame.style.transition = duration
            ? `translate ${duration}ms ease-out`
            : "none";
        frame.style.translate = `${x}px`;
    }

    const duration = () =>
        matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 190;

    function setPreview(next: HTMLElement | undefined) {
        if (preview === next) return;
        preview?.remove();
        preview = next;
        if (preview) kiosk.append(preview);
    }

    function showPreview(delta: Direction) {
        const history = historyEntries();
        const index = history.findIndex((entry) => entry.startsWith("*"));
        const cached =
            index < 0 ? undefined : neighbors.get(history[index + delta]);
        setPreview(
            cached && isReady(cached)
                ? cached
                : delta === 1
                  ? forwardPreview()
                  : undefined,
        );
    }

    function move(x: number, delta: Direction, ms = 0) {
        if (outgoing) slide(outgoing, x, ms);
        if (preview) slide(preview, delta * kiosk.clientWidth + x, ms);
    }

    function clear() {
        preview?.remove();
        preview = undefined;
        outgoing?.classList.remove("swipe-outgoing");
        outgoing?.style.removeProperty("transition");
        outgoing?.style.removeProperty("translate");
        outgoing = null;
        direction = undefined;
        kiosk.classList.remove("swipe-active");
    }

    function finish(delta?: Direction) {
        gesture = undefined;
        if (!outgoing) {
            cancel();
            return;
        }
        suppressClick = true;
        direction = delta;
        if (delta) {
            showPreview(delta);
            navigate(delta);
            return;
        }
        const ms = duration();
        const restingDirection =
            Number.parseFloat(outgoing.style.translate) > 0 ? -1 : 1;
        move(0, restingDirection, ms);
        void delay(ms).then(() => {
            clear();
            cancel();
        });
    }

    function delay(ms: number): Promise<void> {
        return new Promise((resolve) => window.setTimeout(resolve, ms));
    }

    document.addEventListener(
        "pointerdown",
        (event) => {
            if (!event.isPrimary) {
                if (gesture) finish();
                return;
            }
            touchClick = event.pointerType === "touch";
            suppressClick = false;
        },
        true,
    );

    stage.addEventListener("pointerdown", (event) => {
        if (
            !touchClick ||
            !event.isPrimary ||
            gesture ||
            outgoing ||
            !current ||
            event.clientX < 24 ||
            event.clientX > innerWidth - 24 ||
            !hold()
        )
            return;
        gesture = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            time: event.timeStamp,
            peak: 0,
        };
    });
    stage.addEventListener("pointermove", (event) => {
        if (gesture?.id !== event.pointerId) return;
        const dx = event.clientX - gesture.x;
        const dy = event.clientY - gesture.y;
        if (!outgoing) {
            if (Math.hypot(dx, dy) < 8) return;
            if (Math.abs(dx) < 1.35 * Math.abs(dy) || !current) {
                finish();
                return;
            }
            outgoing = current;
            outgoing.classList.add("swipe-outgoing");
            kiosk.classList.add("swipe-active");
            stage.setPointerCapture(event.pointerId);
        }
        gesture.peak = Math.max(gesture.peak, Math.abs(dx));
        const delta = dx > 0 ? -1 : 1;
        showPreview(delta);
        // Keep part of the current frame on screen until we have something
        // to reveal. The threshold still uses the actual finger travel.
        const width = kiosk.clientWidth;
        const limit = preview ? width : width * 0.55;
        const limited = Math.min(Math.abs(dx), limit) * Math.sign(dx);
        move(delta === -1 && !canSwipeBack() ? limited * 0.13 : limited, delta);
    });
    stage.addEventListener("pointerup", (event) => {
        if (gesture?.id !== event.pointerId) return;
        const dx = event.clientX - gesture.x;
        const distance = Math.abs(dx);
        const elapsed = event.timeStamp - gesture.time;
        const threshold = kiosk.clientWidth / 3;
        const quick =
            distance >= 32 &&
            elapsed <= 260 &&
            distance / Math.max(1, elapsed) >= 0.5 &&
            gesture.peak - distance < 10 &&
            gesture.peak < threshold;
        const direction = dx > 0 ? -1 : 1;
        const canNavigate = direction === 1 || canSwipeBack();
        finish(
            (distance >= threshold || quick) && canNavigate
                ? direction
                : undefined,
        );
    });
    stage.addEventListener("pointercancel", (event) => {
        if (event.pointerId === gesture?.id) finish();
    });
    stage.addEventListener("lostpointercapture", (event) => {
        if (event.target === stage && event.pointerId === gesture?.id) finish();
    });
    stage.addEventListener(
        "click",
        (event) => {
            if (
                event.detail &&
                (event instanceof PointerEvent && event.pointerType
                    ? event.pointerType === "touch"
                    : touchClick) &&
                (suppressClick || (event.target as Element).closest(sideAreas))
            ) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        },
        true,
    );

    return {
        isBusy: () => gesture !== undefined || outgoing !== null,
        isNavigating: () => direction !== undefined,
        async animateTo(incoming: HTMLElement | undefined) {
            if (!direction || !outgoing) return;
            if (!preview) setPreview(incoming);
            if (!preview) return;
            const x = Number.parseFloat(outgoing.style.translate) || 0;
            move(x, direction);
            preview.getBoundingClientRect();
            const ms = duration();
            move(-direction * kiosk.clientWidth, direction, ms);
            await delay(ms);
        },
        remember() {
            const key = historyEntries()
                .find((entry) => entry.startsWith("*"))
                ?.slice(1);
            if (!key) return;
            const frame = makePreview(current);
            if (!frame) return;
            neighbors.delete(key);
            neighbors.set(key, frame);
            if (neighbors.size > 4) {
                const oldest = neighbors.keys().next().value;
                if (oldest) neighbors.delete(oldest);
            }
        },
        swapped(frame: HTMLElement) {
            current = frame;
            if (!direction) return;
            // htmx's added class may outlive this swipe. Suppress the configured
            // automatic transition only on the frame inserted by the gesture.
            frame.classList.add("swipe-entered");
            clear();
        },
        failed() {
            direction = undefined;
            const ms = duration();
            if (outgoing) slide(outgoing, 0, ms);
            preview?.remove();
            window.setTimeout(() => {
                clear();
                cancel();
            }, ms);
        },
    };
}
