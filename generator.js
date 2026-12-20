/* =========================================================
   generator.js — Deterministic 50,000-Row Initial Log Dataset
   & 25 Logs/Second Live Microservice Stream
   ========================================================= */

(() => {
  "use strict";

  const SERVICES = [
    "api-gateway",
    "auth-service",
    "billing-worker",
    "cache-redis",
    "db-primary",
    "ingest-pipeline",
    "search-indexer",
    "webhook-relay"
  ];

  const MESSAGES = {
    INFO: [
      "GET /v2/sessions 200 OK latency=14ms region=ap-south-1",
      "Worker heartbeat acknowledged queueDepth=12 activeThreads=8",
      "Token refreshed successfully subject=usr_89421 ttl=3600s",
      "Batch checkpoint committed partition=3 offset=194820",
      "Cache hit ratio steady at 96.4% across cluster-east"
    ],
    WARN: [
      "Upstream response latency degraded p99=480ms threshold=300ms",
      "Connection pool saturation at 82% on replica-read-02",
      "Retrying transient 503 Service Unavailable attempt=2/4",
      "Rate limit approaching for tenant=ent_409 (890/1000 req/min)"
    ],
    ERROR: [
      "Unhandled timeout waiting for payment-processor after 5000ms",
      "FATAL query aborted: deadlock detected on relation orders_idx",
      "JWT signature verification failed: token expired 42s ago",
      "Circuit breaker OPEN for downstream inventory-grpc (errRate=18.4%)"
    ],
    DEBUG: [
      "Parsed request headers content-type=application/json bytes=412",
      "GC minor collection completed pause=1.8ms heapUsed=142MB",
      "Evaluated feature flag virtual_scroll_v2=true for org_112",
      "Resolved DNS SRV record for internal-broker.svc.cluster.local"
    ]
  };

  const WEIGHTED_LEVELS = [
    "INFO", "INFO", "INFO", "INFO", "INFO",
    "DEBUG", "DEBUG",
    "WARN", "WARN",
    "ERROR"
  ];

  function formatTimestamp(ms) {
    const d = new Date(ms);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    const mmm = String(d.getMilliseconds()).padStart(3, "0");
    return `${hh}:${mm}:${ss}.${mmm}`;
  }

  function createLogEntry(seq, timestampMs) {
    const level = WEIGHTED_LEVELS[(seq * 7 + (timestampMs % 11)) % WEIGHTED_LEVELS.length];
    const service = SERVICES[(seq * 3) % SERVICES.length];
    const pool = MESSAGES[level];
    const baseMsg = pool[seq % pool.length];

    return {
      id: seq,
      time: formatTimestamp(timestampMs),
      level,
      service,
      message: `${baseMsg} [req-${(seq % 9000) + 1000}]`
    };
  }

  window.LogGenerator = {
    generateInitialBatch(count = 50000) {
      const logs = new Array(count);
      const startMs = Date.now() - count * 40;
      for (let i = 0; i < count; i++) {
        logs[i] = createLogEntry(i + 1, startMs + i * 40);
      }
      return logs;
    },

    startStream(startSeq, onBatch, ratePerSecond = 25) {
      let nextSeq = startSeq;
      const tickMs = 200;
      const logsPerTick = Math.max(1, Math.round((ratePerSecond * tickMs) / 1000));

      const timerId = setInterval(() => {
        const batch = new Array(logsPerTick);
        const now = Date.now();
        for (let i = 0; i < logsPerTick; i++) {
          batch[i] = createLogEntry(nextSeq++, now + i);
        }
        onBatch(batch);
      }, tickMs);

      return () => clearInterval(timerId);
    }
  };
})();