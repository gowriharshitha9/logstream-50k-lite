# LogStream 50K (Lite) — Zero-Jank Virtualized Terminal

A high-performance browser log inspector built using **pure Vanilla HTML5, CSS3, and ES6+ JavaScript** with zero external frameworks or virtualization libraries. LogStream 50K renders **50,000 initial server logs** plus **25 live streaming logs per second** smoothly while strictly capping active `.log-row` DOM elements at **60 nodes maximum** (`document.querySelectorAll('.log-row').length <= 60`).

- **Repository:** https://github.com/gowriharshitha9/logstream-50k-lite
- **Live Demo:** [https://logstream-50k-lite-seven.vercel.app]

---

## Preview & Demo

- **Screen Recording:** [Watch Demo Video](https://drive.google.com/file/d/1d0-N-tx5oTvZIEsGshrAgfKjmhK5CAKC/view?usp=sharing)

---

## Core Capabilities

- **Fixed 60-Node DOM Pool (`initRowPool`):** Pre-allocates 60 `.log-row` elements once at startup and updates their `textContent` and CSS classes in place rather than creating or removing nodes on scroll.
- **GPU-Composited Window Positioning (`renderVirtualViewport`):** `#scrollSpacer` maintains the full virtual scroll height (`filteredLogs.length * 32px`), while `#visibleWindow` shifts via `translate3d(0, offsetY, 0)` inside a `requestAnimationFrame` batch loop.
- **Sticky Auto-Scroll:** Stays pinned to the newest incoming logs when at the bottom, immediately pauses when the user scrolls upward, and reveals a **Jump to Latest Logs** button.
- **Severity Filtering & Keyword / Regex Search:** Filters instantaneously across `ALL`, `INFO`, `WARN`, `ERROR`, and `DEBUG`, highlights matches safely with DOM text nodes (zero `innerHTML` XSS exposure), supports toggleable Regular Expressions with invalid-pattern detection, and jumps directly to any match with **Prev Match** / **Next Match**.
- **Live Telemetry & Sparkline:** Displays real-time **Total Logs**, **Filtered**, **Active DOM Nodes**, a **Pause / Resume Stream** toggle, and a live HTML5 Canvas `ERROR` / `WARN` rate sparkline.

---

## Hackathon README Questions

### Question 01
> Show me how you update .log-row elements on scroll. Are you reusing a fixed pool of nodes or re-rendering the visible slice, and how do you guarantee it never goes above 60 nodes even if I zoom out?

- **Reusing a Fixed Pool of 60 DOM Nodes:** LogStream reuses a **fixed pool of 60 pre-allocated `.log-row` elements** (`state.rowPool`) created once inside `initRowPool()` at boot—zero nodes are ever appended or removed during scrolling or streaming. On every scroll frame, `renderVirtualViewport()` shifts `#visibleWindow` via `translate3d(0, offsetY, 0)` and loops over `slot = 0 ... MAX_DOM_NODES - 1` (`60`), mutating each pooled row's `textContent` and toggling `.hidden` on any unused trailing slots:
  ```javascript
  for (let slot = 0; slot < MAX_DOM_NODES; slot++) {
    const node = state.rowPool[slot];

    if (slot >= sliceLength) {
      node.el.classList.add("hidden");
      continue;
    }

    const filteredIndex = start + slot;
    const log = state.filteredLogs[filteredIndex];

    node.el.classList.remove("hidden");
    node.colId.textContent = `#${log.id}`;
    node.colTime.textContent = log.time;
    node.colLevel.textContent = log.level;
    node.colLevel.className = `col-level badge-${log.level}`;
    node.colService.textContent = log.service;
    renderHighlightedMessage(node.colMsg, log.message, isMatch);
  }
  ```

- **Guaranteeing `<= 60` Nodes Even When Zoomed Out:** If a user zooms out to 25% in the browser, `viewportHeight` grows much larger so `Math.ceil(viewportHeight / rowHeight) + overscan * 2` can exceed 60. Inside `getVisibleRange()`, `cappedCount` clamps the slice length using `Math.min(MAX_DOM_NODES, rawVisibleCount)` where `MAX_DOM_NODES = 60`, guaranteeing `document.querySelectorAll('.log-row').length` stays capped at 60:
  ```javascript
  function getVisibleRange(scrollTop, viewportHeight, rowHeight, totalCount, overscan = OVERSCAN) {
    if (totalCount === 0) {
      return { start: 0, end: 0, offsetY: 0 };
    }

    const rawStart = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
    const rawVisibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
    const cappedCount = Math.min(MAX_DOM_NODES, rawVisibleCount);
    const end = Math.min(totalCount, rawStart + cappedCount);
    const start = Math.max(0, end - cappedCount);

    return {
      start,
      end,
      offsetY: start * rowHeight
    };
  }
  ```

### Question 02
> While 25 new logs are coming in every second, how does your code know the difference between me scrolling up and your own auto-scroll? Also, how does "Next Match" figure out the exact scrollTop when a level filter is turned on?

- **Distinguishing User Upward Scroll from Programmatic Auto-Scroll:** In **`script.js`**, every programmatic scroll update (`scrollToBottomProgrammatically()` and `jumpToFilteredIndex()`) passes through `setScrollTopProgrammatically(targetTop)`, which sets `state.isProgrammaticScroll = true` before mutating `dom.logViewport.scrollTop` and resets it on the next `requestAnimationFrame`. Upward `wheel` (`event.deltaY < 0`) and keyboard (`ArrowUp`, `PageUp`, `Home`) listeners also call `pauseAutoScroll()` immediately. When `handleViewportScroll()` fires with `state.isProgrammaticScroll === false` and `distanceFromBottom > 28px`, it pauses auto-scroll and shows **Jump to Latest Logs**:
  ```javascript
  function setScrollTopProgrammatically(targetTop) {
    state.isProgrammaticScroll = true;
    dom.logViewport.scrollTop = targetTop;
    requestAnimationFrame(() => {
      state.isProgrammaticScroll = false;
    });
  }

  function handleViewportScroll() {
    if (!state.isProgrammaticScroll) {
      const { scrollTop, scrollHeight, clientHeight } = dom.logViewport;
      const distanceFromBottom = scrollHeight - (scrollTop + clientHeight);

      if (distanceFromBottom > BOTTOM_PIN_THRESHOLD_PX) {
        pauseAutoScroll();
      } else if (!state.isAutoScrollPinned && distanceFromBottom <= 6) {
        state.isAutoScrollPinned = true;
        dom.jumpLatestBtn.classList.add("hidden");
      }
    }

    scheduleRender();
  }
  ```

- **Computing Exact `scrollTop` for "Next Match" When a Level Filter Is Active:** Instead of indexing matches against `state.allLogs` (which would produce wrong vertical offsets when rows are hidden by a level filter), `rebuildSearchMatchIndex()` scans **`state.filteredLogs`**—the exact filtered array rendered by the virtual scroller—and stores each matching row's 0-based index in `state.matchFilteredIndices`. When **Next Match** (`navigateMatch(1)`) runs, it retrieves `targetFilteredIndex = state.matchFilteredIndices[state.activeMatchCursor]` and multiplies by `ROW_HEIGHT` (`32px`) inside `jumpToFilteredIndex()`:
  ```javascript
  function jumpToFilteredIndex(filteredIndex) {
    pauseAutoScroll();

    const viewportHeight = dom.logViewport.clientHeight || 600;
    const targetRowTop = filteredIndex * ROW_HEIGHT;
    const centeredScrollTop = Math.max(
      0,
      targetRowTop - Math.floor(viewportHeight / 2) + Math.floor(ROW_HEIGHT / 2)
    );

    setScrollTopProgrammatically(centeredScrollTop);
  }
  ```

---

## Project Structure

```text
logstream-50k-lite/
├── index.html
├── style.css
├── generator.js
├── script.js
└── README.md
```

## Local Setup

1. Clone the repository:
   ```bash
   git clone [https://github.com/gowriharshitha9/logstream-50k-lite.git](https://github.com/gowriharshitha9/logstream-50k-lite.git)
   ```
2. Open `index.html` in any modern browser or serve via VS Code Live Server. No build step or external dependencies are required.
