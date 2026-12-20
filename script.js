/* =========================================================
   LogStream 50K (Lite) — Zero-Jank Virtualized Terminal Engine
   Hard 60-Node DOM Pool | Sticky Auto-Scroll | O(1) Match Jump
   ========================================================= */

(() => {
  "use strict";

  const INITIAL_COUNT = 50000;
  const STREAM_RATE_PER_SEC = 25;
  const ROW_HEIGHT = 32; // Must match --row-height in style.css
  const MAX_DOM_NODES = 60; // Strict hard cap: document.querySelectorAll('.log-row').length <= 60
  const OVERSCAN = 4;
  const BOTTOM_PIN_THRESHOLD_PX = 28;

  // DOM References
  const dom = {
    totalLogsCount: document.getElementById("totalLogsCount"),
    filteredLogsCount: document.getElementById("filteredLogsCount"),
    domNodesCount: document.getElementById("domNodesCount"),
    errorSparkline: document.getElementById("errorSparkline"),
    toggleStreamBtn: document.getElementById("toggleStreamBtn"),

    levelButtons: document.querySelectorAll(".level-btn"),
    searchInputWrap: document.getElementById("searchInputWrap"),
    searchInput: document.getElementById("searchInput"),
    regexToggleBtn: document.getElementById("regexToggleBtn"),
    clearSearchBtn: document.getElementById("clearSearchBtn"),
    matchCounter: document.getElementById("matchCounter"),
    prevMatchBtn: document.getElementById("prevMatchBtn"),
    nextMatchBtn: document.getElementById("nextMatchBtn"),

    logViewport: document.getElementById("logViewport"),
    scrollSpacer: document.getElementById("scrollSpacer"),
    visibleWindow: document.getElementById("visibleWindow"),
    jumpLatestBtn: document.getElementById("jumpLatestBtn")
  };

  // Application State
  const state = {
    allLogs: [],
    filteredLogs: [],
    activeLevel: "ALL",
    searchQuery: "",
    useRegex: false,
    compiledRegex: null,

    // Search match indices inside state.filteredLogs
    matchFilteredIndices: [],
    activeMatchCursor: -1,

    // Streaming & Sticky Scroll State
    isPaused: false,
    stopStreamFn: null,
    isAutoScrollPinned: true,
    isProgrammaticScroll: false,
    rafRenderScheduled: false,

    // Fixed 60-node DOM pool
    rowPool: [],

    // Error-rate sparkline ring buffer (30 buckets = 30 seconds)
    errorBuckets: new Array(30).fill(0),
    currentBucketErrors: 0
  };

  /* =========================================================
     1. Fixed 60-Node DOM Pool Initialization (Zero Node Churn)
     ========================================================= */

  function initRowPool() {
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < MAX_DOM_NODES; i++) {
      const row = document.createElement("div");
      row.className = "log-row hidden";

      const colId = document.createElement("span");
      colId.className = "col-id";

      const colTime = document.createElement("span");
      colTime.className = "col-time";

      const colLevel = document.createElement("span");
      colLevel.className = "col-level";

      const colService = document.createElement("span");
      colService.className = "col-service";

      const colMsg = document.createElement("span");
      colMsg.className = "col-msg";

      row.append(colId, colTime, colLevel, colService, colMsg);
      fragment.appendChild(row);

      state.rowPool.push({
        el: row,
        colId,
        colTime,
        colLevel,
        colService,
        colMsg
      });
    }

    dom.visibleWindow.innerHTML = "";
    dom.visibleWindow.appendChild(fragment);
  }

  /* =========================================================
     2. Virtual Window Calculation (Hard Capped at 60 Nodes)
     ========================================================= */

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

  function scheduleRender() {
    if (state.rafRenderScheduled) return;
    state.rafRenderScheduled = true;
    requestAnimationFrame(() => {
      state.rafRenderScheduled = false;
      renderVirtualViewport();
    });
  }

  function renderVirtualViewport() {
    const totalFiltered = state.filteredLogs.length;
    const totalHeight = totalFiltered * ROW_HEIGHT;
    dom.scrollSpacer.style.height = `${totalHeight}px`;

    const scrollTop = dom.logViewport.scrollTop;
    const viewportHeight = dom.logViewport.clientHeight || 600;
    const { start, end, offsetY } = getVisibleRange(
      scrollTop,
      viewportHeight,
      ROW_HEIGHT,
      totalFiltered,
      OVERSCAN
    );

    dom.visibleWindow.style.transform = `translate3d(0, ${offsetY}px, 0)`;

    const activeTargetFilteredIdx =
      state.activeMatchCursor >= 0 ? state.matchFilteredIndices[state.activeMatchCursor] : -1;

    const sliceLength = end - start;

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

      const isMatch = doesLogMatchSearch(log);
      const isFocusedMatch = filteredIndex === activeTargetFilteredIdx;

      node.el.classList.toggle("match-row", isMatch);
      node.el.classList.toggle("active-match", isFocusedMatch);

      renderHighlightedMessage(node.colMsg, log.message, isMatch);
    }

    updateStatsHUD(sliceLength);
  }

  /**
   * Renders safe highlighted fragments using DOM nodes (zero innerHTML XSS risk).
   */
  function renderHighlightedMessage(container, message, isMatch) {
    if (!isMatch || !state.searchQuery) {
      container.textContent = message;
      return;
    }

    container.textContent = "";

    if (state.useRegex && state.compiledRegex) {
      const regex = new RegExp(state.compiledRegex.source, "gi");
      let lastIdx = 0;
      let match;
      while ((match = regex.exec(message)) !== null) {
        if (match[0].length === 0) break;
        if (match.index > lastIdx) {
          container.appendChild(document.createTextNode(message.slice(lastIdx, match.index)));
        }
        const mark = document.createElement("span");
        mark.className = "search-highlight";
        mark.textContent = match[0];
        container.appendChild(mark);
        lastIdx = match.index + match[0].length;
      }
      if (lastIdx < message.length) {
        container.appendChild(document.createTextNode(message.slice(lastIdx)));
      }
      return;
    }

    const lowerMsg = message.toLowerCase();
    const lowerQuery = state.searchQuery.toLowerCase();
    const qLen = lowerQuery.length;
    let cursor = 0;
    let hit = lowerMsg.indexOf(lowerQuery, cursor);

    while (hit !== -1) {
      if (hit > cursor) {
        container.appendChild(document.createTextNode(message.slice(cursor, hit)));
      }
      const mark = document.createElement("span");
      mark.className = "search-highlight";
      mark.textContent = message.slice(hit, hit + qLen);
      container.appendChild(mark);
      cursor = hit + qLen;
      hit = lowerMsg.indexOf(lowerQuery, cursor);
    }

    if (cursor < message.length) {
      container.appendChild(document.createTextNode(message.slice(cursor)));
    }
  }

  /* =========================================================
     3. Filtering, Keyword/Regex Search & Jump-to-Match
     ========================================================= */

  function matchesLevel(log) {
    return state.activeLevel === "ALL" || log.level === state.activeLevel;
  }

  function doesLogMatchSearch(log) {
    if (!state.searchQuery) return false;

    if (state.useRegex) {
      if (!state.compiledRegex) return false;
      return (
        state.compiledRegex.test(log.message) ||
        state.compiledRegex.test(log.service) ||
        state.compiledRegex.test(log.level)
      );
    }

    const q = state.searchQuery.toLowerCase();
    return (
      log.message.toLowerCase().includes(q) ||
      log.service.toLowerCase().includes(q) ||
      String(log.id).includes(q)
    );
  }

  function rebuildFilteredView(preserveScrollPosition = false) {
    const prevScrollTop = dom.logViewport.scrollTop;

    if (state.activeLevel === "ALL") {
      state.filteredLogs = state.allLogs;
    } else {
      state.filteredLogs = state.allLogs.filter(matchesLevel);
    }

    rebuildSearchMatchIndex(false);

    if (state.isAutoScrollPinned) {
      scrollToBottomProgrammatically();
    } else if (preserveScrollPosition) {
      const maxScroll = Math.max(0, state.filteredLogs.length * ROW_HEIGHT - dom.logViewport.clientHeight);
      setScrollTopProgrammatically(Math.min(prevScrollTop, maxScroll));
    }

    scheduleRender();
  }

  function rebuildSearchMatchIndex(jumpToFirst = true) {
    state.matchFilteredIndices = [];
    state.activeMatchCursor = -1;

    if (state.searchQuery && (!state.useRegex || state.compiledRegex)) {
      for (let i = 0; i < state.filteredLogs.length; i++) {
        if (doesLogMatchSearch(state.filteredLogs[i])) {
          state.matchFilteredIndices.push(i);
        }
      }
    }

    if (state.matchFilteredIndices.length > 0 && jumpToFirst) {
      state.activeMatchCursor = 0;
      jumpToFilteredIndex(state.matchFilteredIndices[0]);
    }

    updateMatchUI();
    scheduleRender();
  }

  function navigateMatch(delta) {
    const totalMatches = state.matchFilteredIndices.length;
    if (totalMatches === 0) return;

    if (state.activeMatchCursor === -1) {
      state.activeMatchCursor = 0;
    } else {
      state.activeMatchCursor = (state.activeMatchCursor + delta + totalMatches) % totalMatches;
    }

    const targetFilteredIndex = state.matchFilteredIndices[state.activeMatchCursor];
    jumpToFilteredIndex(targetFilteredIndex);
    updateMatchUI();
    scheduleRender();
  }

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

  function updateMatchUI() {
    const total = state.matchFilteredIndices.length;
    if (!state.searchQuery) {
      dom.matchCounter.textContent = "0 matches";
      dom.prevMatchBtn.disabled = true;
      dom.nextMatchBtn.disabled = true;
      return;
    }

    if (state.useRegex && !state.compiledRegex) {
      dom.matchCounter.textContent = "Invalid regex";
      dom.prevMatchBtn.disabled = true;
      dom.nextMatchBtn.disabled = true;
      return;
    }

    const currentDisplay = total > 0 && state.activeMatchCursor >= 0 ? state.activeMatchCursor + 1 : 0;
    dom.matchCounter.textContent = `${currentDisplay} / ${total}`;
    dom.prevMatchBtn.disabled = total === 0;
    dom.nextMatchBtn.disabled = total === 0;
  }

  /* =========================================================
     4. Sticky Auto-Scroll vs. Human Scroll Detection
     ========================================================= */

  function setScrollTopProgrammatically(targetTop) {
    state.isProgrammaticScroll = true;
    dom.logViewport.scrollTop = targetTop;
    requestAnimationFrame(() => {
      state.isProgrammaticScroll = false;
    });
  }

  function scrollToBottomProgrammatically() {
    const maxScroll = Math.max(0, state.filteredLogs.length * ROW_HEIGHT - dom.logViewport.clientHeight);
    setScrollTopProgrammatically(maxScroll);
  }

  function pauseAutoScroll() {
    if (!state.isAutoScrollPinned) return;
    state.isAutoScrollPinned = false;
    dom.jumpLatestBtn.classList.remove("hidden");
  }

  function resumeAutoScroll() {
    state.isAutoScrollPinned = true;
    dom.jumpLatestBtn.classList.add("hidden");
    scrollToBottomProgrammatically();
    scheduleRender();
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

  /* =========================================================
     5. Live Streaming Ingestion & Canvas Sparkline
     ========================================================= */

  function handleIncomingBatch(batch) {
    for (let i = 0; i < batch.length; i++) {
      const log = batch[i];
      state.allLogs.push(log);

      if (log.level === "ERROR" || log.level === "WARN") {
        state.currentBucketErrors++;
      }

      if (matchesLevel(log)) {
        const newFilteredIdx = state.filteredLogs.length;
        if (state.activeLevel !== "ALL") {
          state.filteredLogs.push(log);
        }
        if (doesLogMatchSearch(log)) {
          state.matchFilteredIndices.push(newFilteredIdx);
        }
      }
    }

    if (state.searchQuery) {
      updateMatchUI();
    }

    if (state.isAutoScrollPinned) {
      dom.scrollSpacer.style.height = `${state.filteredLogs.length * ROW_HEIGHT}px`;
      scrollToBottomProgrammatically();
    }

    scheduleRender();
  }

  function renderSparkline() {
    const canvas = dom.errorSparkline;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);

    const data = state.errorBuckets;
    const maxVal = Math.max(8, ...data);
    const stepX = w / (data.length - 1);

    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = i * stepX;
      const y = h - 3 - (data[i] / maxVal) * (h - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  function updateStatsHUD(activeVisibleCount) {
    dom.totalLogsCount.textContent = state.allLogs.length.toLocaleString();
    dom.filteredLogsCount.textContent = state.filteredLogs.length.toLocaleString();
    dom.domNodesCount.textContent = `${activeVisibleCount} / ${MAX_DOM_NODES}`;
  }

  /* =========================================================
     6. Event Listeners & Boot Sequence
     ========================================================= */

  function handleSearchInputChange() {
    state.searchQuery = dom.searchInput.value.trim();
    dom.clearSearchBtn.classList.toggle("hidden", state.searchQuery.length === 0);

    if (state.useRegex && state.searchQuery) {
      try {
        state.compiledRegex = new RegExp(state.searchQuery, "i");
        dom.searchInputWrap.classList.remove("invalid-regex");
      } catch (_err) {
        state.compiledRegex = null;
        dom.searchInputWrap.classList.add("invalid-regex");
      }
    } else {
      state.compiledRegex = null;
      dom.searchInputWrap.classList.remove("invalid-regex");
    }

    rebuildSearchMatchIndex(true);
  }

  function bindEvents() {
    dom.logViewport.addEventListener("scroll", handleViewportScroll, { passive: true });

    dom.logViewport.addEventListener(
      "wheel",
      (event) => {
        if (event.deltaY < 0) pauseAutoScroll();
      },
      { passive: true }
    );

    dom.logViewport.addEventListener("keydown", (event) => {
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") {
        pauseAutoScroll();
      }
    });

    dom.jumpLatestBtn.addEventListener("click", resumeAutoScroll);

    dom.toggleStreamBtn.addEventListener("click", () => {
      state.isPaused = !state.isPaused;
      if (state.isPaused) {
        if (state.stopStreamFn) state.stopStreamFn();
        dom.toggleStreamBtn.textContent = "Resume Stream";
        dom.toggleStreamBtn.classList.add("paused");
        dom.toggleStreamBtn.setAttribute("aria-pressed", "true");
      } else {
        state.stopStreamFn = window.LogGenerator.startStream(
          state.allLogs.length + 1,
          handleIncomingBatch,
          STREAM_RATE_PER_SEC
        );
        dom.toggleStreamBtn.textContent = "Pause Stream (25/s)";
        dom.toggleStreamBtn.classList.remove("paused");
        dom.toggleStreamBtn.setAttribute("aria-pressed", "false");
      }
    });

    dom.levelButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeLevel = btn.dataset.level;
        dom.levelButtons.forEach((b) => b.classList.toggle("active", b === btn));
        rebuildFilteredView(true);
      });
    });

    dom.searchInput.addEventListener("input", handleSearchInputChange);
    dom.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        navigateMatch(event.shiftKey ? -1 : 1);
      }
    });

    dom.regexToggleBtn.addEventListener("click", () => {
      state.useRegex = !state.useRegex;
      dom.regexToggleBtn.classList.toggle("active", state.useRegex);
      dom.regexToggleBtn.setAttribute("aria-pressed", String(state.useRegex));
      handleSearchInputChange();
    });

    dom.clearSearchBtn.addEventListener("click", () => {
      dom.searchInput.value = "";
      handleSearchInputChange();
      dom.searchInput.focus();
    });

    dom.prevMatchBtn.addEventListener("click", () => navigateMatch(-1));
    dom.nextMatchBtn.addEventListener("click", () => navigateMatch(1));

    window.addEventListener("resize", scheduleRender);
  }

  // Boot Application
  initRowPool();
  state.allLogs = window.LogGenerator.generateInitialBatch(INITIAL_COUNT);
  state.filteredLogs = state.allLogs;

  bindEvents();
  dom.scrollSpacer.style.height = `${state.filteredLogs.length * ROW_HEIGHT}px`;
  scrollToBottomProgrammatically();
  renderVirtualViewport();
  renderSparkline();

  state.stopStreamFn = window.LogGenerator.startStream(
    state.allLogs.length + 1,
    handleIncomingBatch,
    STREAM_RATE_PER_SEC
  );

  setInterval(() => {
    state.errorBuckets.shift();
    state.errorBuckets.push(state.currentBucketErrors);
    state.currentBucketErrors = 0;
    renderSparkline();
  }, 1000);
})();