/**
 * Métriques Prometheus (cahier des charges, section 10) : parties actives, durée de résolution d'un
 * tour (NF01), latence de diffusion après le verrouillage (NF02), plus les métriques du process Node.
 * Servies sur GET /metrics, que Caddy ne relaie pas : seul le réseau interne peut les lire.
 */
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { MatchMetrics } from '../../domain/ports';

export interface MetricsSources {
  /** Parties en cours (Redis). */
  activeMatches: () => Promise<number>;
  /** Connexions WebSocket ouvertes. */
  connectedSockets: () => number;
}

export class PrometheusMetrics implements MatchMetrics {
  readonly registry = new Registry();
  private readonly resolution: Histogram;
  private readonly broadcast: Histogram;
  private readonly ended: Counter<'outcome'>;

  constructor(sources: MetricsSources) {
    const registers = [this.registry];
    collectDefaultMetrics({ register: this.registry, prefix: 'lineup_' });
    new Gauge({
      name: 'lineup_matches_active',
      help: 'Parties en cours.',
      registers,
      async collect() {
        this.set(await sources.activeMatches());
      },
    });
    new Gauge({
      name: 'lineup_sockets_connected',
      help: 'Connexions WebSocket ouvertes.',
      registers,
      collect() {
        this.set(sources.connectedSockets());
      },
    });
    this.resolution = new Histogram({
      name: 'lineup_turn_resolution_seconds',
      help: "Calcul d'un tour : moteur, vues et événements filtrés des deux camps (NF01 : < 50 ms).",
      buckets: [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1],
      registers,
    });
    this.broadcast = new Histogram({
      name: 'lineup_turn_broadcast_seconds',
      help: 'Du verrouillage du tour à l’envoi du résultat aux deux joueurs (NF02 : p95 < 200 ms).',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2],
      registers,
    });
    this.ended = new Counter({
      name: 'lineup_matches_ended_total',
      help: 'Parties terminées, par issue.',
      labelNames: ['outcome'],
      registers,
    });
  }

  turnResolved({ resolutionMs, broadcastMs }: { resolutionMs: number; broadcastMs: number }): void {
    this.resolution.observe(resolutionMs / 1000);
    this.broadcast.observe(Math.max(0, broadcastMs) / 1000);
  }

  matchEnded(outcome: 'finished' | 'aborted'): void {
    this.ended.inc({ outcome });
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
