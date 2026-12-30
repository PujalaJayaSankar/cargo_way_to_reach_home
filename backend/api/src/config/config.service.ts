import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';
import { nowIso } from '../common/util';

/** Config keys and seed values from TRD Appendix A. */
export const CONFIG_DEFAULTS: Record<string, number | string | boolean> = {
  cancel_free_window_seconds: 300,
  waiting_grace_minutes: 5,
  waiting_rate_per_minute_cents: 50,
  driver_inactivity_minutes: 5,
  offer_ttl_seconds: 20,
  match_timeout_seconds: 900,
  estimate_validity_seconds: 300,
  reestimate_eta_delta_minutes: 3,
  reestimate_route_deviation_km: 2,
  arrival_geofence_meters: 150,
  max_emergency_contacts: 2,
  dispute_window_hours: 48,
  dispute_sla_hours: 48,
  refund_sla_hours: 48,
  refund_auto_partial_base_fare_pct: 50,
  driver_min_rating: 4.0,
  driver_min_rating_count: 10,
  tracking_interval_en_route_seconds: 15,
  tracking_interval_in_transit_seconds: 30,
  eta_refresh_seconds: 30,
  // AI hybrid RAG chatbot (chatbot TRD 5-8). Read on every request, so a change
  // in the admin config page applies without a restart (hot reload).
  chatbot_enabled: true,
  chatbot_llm_base_url: '',
  chatbot_llm_timeout_ms: 15000,
  chatbot_embedding_timeout_ms: 500,
  chatbot_top_k: 5,
  chatbot_confidence_threshold: 0.65,
  chatbot_rate_limit_user_per_min: 10,
  chatbot_rate_limit_staff_per_min: 60,
};

interface ConfigDoc {
  _id: string;
  key?: string;
  value: string;
  updated_by?: string | null;
  updated_at?: string;
}

@Injectable()
export class ConfigService {
  constructor(private readonly db: DatabaseService) {}

  async get<T = number>(key: string): Promise<T> {
    const row = await this.db.collection('configs').findOne<ConfigDoc>({ _id: key as never }, { projection: { value: 1 } });
    if (row) {
      try {
        return JSON.parse(row.value) as T;
      } catch {
        // fall through to defaults
      }
    }
    return CONFIG_DEFAULTS[key] as T;
  }

  async getNumber(key: string): Promise<number> {
    return Number(await this.get(key));
  }

  async all(): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = { ...CONFIG_DEFAULTS };
    const rows = await this.db.collection('configs').find<ConfigDoc>({}, { projection: { value: 1 } }).toArray();
    for (const row of rows) {
      try {
        result[row._id] = JSON.parse(row.value);
      } catch {
        result[row._id] = row.value;
      }
    }
    return result;
  }

  async set(key: string, value: unknown, actorId?: string): Promise<void> {
    if (!(key in CONFIG_DEFAULTS)) {
      throw new Error(`Unknown config key: ${key}`);
    }
    await this.db.collection('configs').updateOne(
      { _id: key as never },
      {
        $set: { key, value: JSON.stringify(value), updated_by: actorId ?? null, updated_at: nowIso() },
      },
      { upsert: true },
    );
  }
}
