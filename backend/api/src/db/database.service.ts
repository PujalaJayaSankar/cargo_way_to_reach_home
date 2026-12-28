import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { MongoClient, Db, Collection, Document } from 'mongodb';
import { getServers, setServers } from 'node:dns';
import { resolve } from 'node:path';
import { ensureIndexes } from './schema';
import { ensureAdminUser, seedConfig } from './seed';
import { adminName, adminPhone } from '../common/admin';

/** Load backend/api/.env so the MongoDB URL is available when the shell does not set it. */
function loadEnv(): void {
  const envPath = resolve(__dirname, '..', '..', '.env');
  try {
    process.loadEnvFile(envPath);
  } catch {
    // No .env file. Use the shell environment.
  }
}
loadEnv();

const DEFAULT_DB_NAME = 'cargo';

// One client per URL, shared by all DatabaseService instances in this process.
const clients = new Map<string, { client: MongoClient; refs: number }>();

/** Read the database name from the URL path, for example mongodb+srv://host/cargo?x=1 -> cargo. */
function dbNameFromUrl(url: string): string | undefined {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(url);
  return match?.[1] ? decodeURIComponent(match[1]) : undefined;
}

/**
 * Node's own DNS lookup can fail on some networks (VPN or a local DNS stub).
 * For mongodb+srv URLs, use public DNS when the local resolver is only loopback.
 * Set MONGODB_DNS_SERVERS (comma separated) to pick other servers.
 */
function ensureDns(url: string): void {
  if (!url.startsWith('mongodb+srv://')) return;
  const override = process.env.MONGODB_DNS_SERVERS;
  if (override) {
    const servers = override.split(',').map((s) => s.trim()).filter(Boolean);
    if (servers.length > 0) setServers(servers);
    return;
  }
  const servers = getServers();
  if (servers.length === 0 || servers.every((s) => s === '127.0.0.1' || s === '::1' || s === '0.0.0.0')) {
    try {
      setServers(['8.8.8.8', '1.1.1.1']);
    } catch {
      // Keep the system resolver.
    }
  }
}

/** True when MongoDB rejected a write because a unique index already has the value. */
export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

/**
 * MongoDB storage adapter.
 *
 * Every SQL table from the TRD shape is a collection. Documents keep the same
 * field names as before (money in integer cents, ISO-8601 text timestamps,
 * lat/lng numbers). Each document has `_id` equal to its `id` value, so code
 * that reads the row types still works.
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private client?: MongoClient;
  private database?: Db;
  private poolKey?: string;

  async onModuleInit(): Promise<void> {
    if (this.database) return;
    const url = process.env.MONGODB_URL;
    if (!url) {
      throw new Error('MONGODB_URL is not set. Put it in backend/api/.env or in the environment.');
    }
    await this.connect(url);
    if (process.env.SEED_ON_START !== 'false') {
      // Live start seeds only the catalogue (categories and rate cards).
      // Demo users and bookings are never added to a live database.
      await seedConfig(this);
    }
    // Always keep the single admin account (default: +917995807245, Rafi).
    await ensureAdminUser(this, adminPhone(), adminName());
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  /**
   * Connect to MongoDB and make sure the indexes exist.
   * `dbName` overrides the database name in the URL (used by tests).
   */
  async connect(url: string, dbName?: string): Promise<void> {
    if (this.database) return;
    ensureDns(url);
    let entry = clients.get(url);
    if (!entry) {
      const client = new MongoClient(url, { serverSelectionTimeoutMS: 15000 });
      await client.connect();
      entry = { client, refs: 0 };
      clients.set(url, entry);
    }
    entry.refs += 1;
    this.client = entry.client;
    this.poolKey = url;
    this.database = entry.client.db(dbName ?? process.env.MONGODB_DB ?? dbNameFromUrl(url) ?? DEFAULT_DB_NAME);
    await ensureIndexes(this.database);
  }

  /** MongoDB database handle. */
  get db(): Db {
    if (!this.database) throw new Error('Database is not connected');
    return this.database;
  }

  collection<T extends Document = Document>(name: string): Collection<T> {
    return this.db.collection<T>(name);
  }

  /** Remove every document but keep the collections and indexes. Tests use this between runs. */
  async reset(): Promise<void> {
    const names = (await this.db.listCollections().toArray()).map((c) => c.name);
    await Promise.all(names.map((name) => this.collection(name).deleteMany({})));
  }

  async close(): Promise<void> {
    if (!this.client || !this.poolKey) return;
    const entry = clients.get(this.poolKey);
    this.client = undefined;
    this.database = undefined;
    this.poolKey = undefined;
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs <= 0) {
      clients.delete(this.poolKey ?? '');
      await entry.client.close();
    }
  }
}
