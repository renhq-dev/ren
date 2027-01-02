export {
  DatabaseClosedError,
  DatabaseOpenError,
  DatabaseSchemaTooNewError,
  openDaemonDatabase,
  type DaemonDatabase,
  type Migration,
  type ReadSql,
  type SchemaModule,
  type SqlValue,
  type WalCheckpointResult,
  type WriteSql,
} from "./internal/daemon-database.js";
