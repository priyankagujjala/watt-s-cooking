import { ingestEnvelope, isValidEnvelope } from './ingest.js';

/**
 * Pure helper: advance contiguous sequence cursor over sorted integer seqs.
 */
export function advanceContiguousSeq(currentContiguous, sortedSeqs) {
  let contiguous = Number(currentContiguous || 0);
  for (const raw of sortedSeqs) {
    const s = Number(raw);
    if (s === contiguous + 1) {
      contiguous = s;
    } else if (s > contiguous + 1) {
      break;
    }
  }
  return contiguous;
}

/**
 * Ingest one or more envelopes idempotently, update `sync_state`
 * (highest_seq, last_contiguous_seq, total_received, duplicates_dropped, gaps_detected),
 * and return the updated sync state plus per-envelope results.
 */
export async function ingestWithSyncTracking(pool, deviceId, rawItems) {
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const validItems = items
    .filter((env) => isValidEnvelope(env))
    .sort((a, b) => a.seq - b.seq);

  if (validItems.length === 0) {
    return { results: [], syncState: null };
  }

  const hasConnect = typeof pool.connect === 'function';
  const client = hasConnect ? await pool.connect() : pool;
  try {
    if (hasConnect) await client.query('BEGIN');

    await client.query(
      `INSERT INTO sync_state (device_id) VALUES ($1)
       ON CONFLICT (device_id) DO NOTHING`,
      [deviceId],
    );

    const stateRes = await client.query(
      `SELECT last_contiguous_seq, highest_seq, total_received, duplicates_dropped, gaps_detected
       FROM sync_state WHERE device_id = $1 FOR UPDATE`,
      [deviceId],
    );
    const prev = stateRes.rows[0] || {
      last_contiguous_seq: 0,
      highest_seq: 0,
      total_received: 0,
      duplicates_dropped: 0,
      gaps_detected: 0,
    };

    let highestSeq = Number(prev.highest_seq || 0);
    let totalReceived = Number(prev.total_received || 0);
    let duplicatesDropped = Number(prev.duplicates_dropped || 0);
    let gapsDetected = Number(prev.gaps_detected || 0);
    let contiguousSeq = Number(prev.last_contiguous_seq || 0);

    const results = [];
    for (const env of validItems) {
      const res = await ingestEnvelope(client, env);
      results.push(res);
      if (res.inserted) {
        totalReceived += 1;
        if (env.seq > highestSeq + 1 && highestSeq > 0) {
          gapsDetected += 1;
        }
        if (env.seq > highestSeq) {
          highestSeq = env.seq;
        }
      } else {
        duplicatesDropped += 1;
      }
    }

    const seqsRes = await client.query(
      `SELECT seq FROM (
         SELECT seq FROM readings WHERE device_id = $1 AND seq > $2
         UNION ALL
         SELECT seq FROM relay_events WHERE device_id = $1 AND seq > $2
       ) AS combined
       ORDER BY seq ASC`,
      [deviceId, contiguousSeq],
    );
    contiguousSeq = advanceContiguousSeq(
      contiguousSeq,
      seqsRes.rows.map((r) => r.seq),
    );

    await client.query(
      `UPDATE sync_state
       SET last_contiguous_seq = $2,
           highest_seq = $3,
           total_received = $4,
           duplicates_dropped = $5,
           gaps_detected = $6,
           updated_at = NOW()
       WHERE device_id = $1`,
      [deviceId, contiguousSeq, highestSeq, totalReceived, duplicatesDropped, gapsDetected],
    );

    if (hasConnect) await client.query('COMMIT');

    return {
      results,
      syncState: {
        device_id: deviceId,
        last_contiguous_seq: contiguousSeq,
        highest_seq: highestSeq,
        total_received: totalReceived,
        duplicates_dropped: duplicatesDropped,
        gaps_detected: gapsDetected,
        missing: Math.max(0, highestSeq - totalReceived),
        backlog: Math.max(0, highestSeq - contiguousSeq),
      },
    };
  } catch (err) {
    if (hasConnect) await client.query('ROLLBACK');
    throw err;
  } finally {
    if (hasConnect) client.release();
  }
}
