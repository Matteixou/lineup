import { describe, expect, it } from 'vitest';
import { PrometheusMetrics } from '../../src/adapters/system/metrics';

describe('métriques Prometheus', () => {
  it('compte les tours, range la diffusion dans le bon seuil et lit les jauges à la collecte', async () => {
    let active = 3;
    const metrics = new PrometheusMetrics({
      activeMatches: () => Promise.resolve(active),
      connectedSockets: () => 6,
    });
    metrics.turnResolved({ resolutionMs: 4, broadcastMs: 120 });
    metrics.turnResolved({ resolutionMs: 2, broadcastMs: 250 });
    metrics.matchEnded('finished');
    active = 2;

    const text = await metrics.render();
    expect(metrics.contentType).toContain('text/plain');
    expect(text).toMatch(/^lineup_matches_active 2$/m);
    expect(text).toMatch(/^lineup_sockets_connected 6$/m);
    expect(text).toMatch(/^lineup_turn_resolution_seconds_count 2$/m);
    // 120 ms tombe sous le seuil de 200 ms (NF02), 250 ms au-dessus.
    expect(text).toMatch(/^lineup_turn_broadcast_seconds_bucket\{le="0.2"\} 1$/m);
    expect(text).toMatch(/^lineup_turn_broadcast_seconds_bucket\{le="0.3"\} 2$/m);
    expect(text).toMatch(/^lineup_matches_ended_total\{outcome="finished"\} 1$/m);
    expect(text).toMatch(/^lineup_process_cpu_seconds_total /m);
  });
});
