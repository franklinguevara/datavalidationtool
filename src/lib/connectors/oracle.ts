import 'server-only';
import { DbError } from './errors';
import type { DbConnector, QueryResult, TestConnectionResult } from './types';

export const oracleEnabled = () => ['true', '1'].includes(process.env.DVT_ENABLE_ORACLE ?? '');

/** Stretch goal (SPEC §0 D1): stubbed until implemented. */
export class OracleConnector implements DbConnector {
  constructor() {
    if (!oracleEnabled()) {
      throw new DbError(
        'The Oracle connector is not enabled (set DVT_ENABLE_ORACLE=true)',
        'oracle disabled',
      );
    }
  }
  private notImplemented(): never {
    throw new DbError('The Oracle connector is not implemented yet', 'oracle not implemented');
  }
  async connect(): Promise<void> {
    this.notImplemented();
  }
  async testConnection(): Promise<TestConnectionResult> {
    this.notImplemented();
  }
  async query(): Promise<QueryResult> {
    this.notImplemented();
  }
  async close(): Promise<void> {}
}
