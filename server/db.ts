
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import mysql from 'mysql2/promise';
import Database from 'better-sqlite3';
import * as schemaMysql from '../shared/schema.mysql';
import * as schemaSqlite from '../shared/schema.sqlite';

const connectionString = process.env.DATABASE_URL || '';
const erpnextEnabled = process.env.ERPNEXT_ENABLED === 'true';
const useMysql = connectionString && !connectionString.includes('file:') && !erpnextEnabled;

let db: any;
let mysqlDb: any = null;
let sqliteDb: any = null;
let hasBothDatabases = false;

// Initialize SQLite
const sqliteConnection = new Database('./local.db');
sqliteDb = drizzleSqlite(sqliteConnection, { schema: schemaSqlite });

// Try to initialize MySQL (only if ERPNext is disabled)
(async () => {
  if (erpnextEnabled) {
    console.log('ERPNext integration enabled - using SQLite for local data, ERPNext for backend');
    db = sqliteDb;
  } else if (useMysql) {
    try {
      const mysqlConnection = mysql.createPool(connectionString);
      // Test the connection before using it
      await mysqlConnection.query('SELECT 1');
      mysqlDb = drizzleMysql(mysqlConnection, { schema: schemaMysql, mode: 'default' });
      hasBothDatabases = true;
      db = mysqlDb; // Use MySQL as primary when available
      console.log('Connected to MySQL (primary) with MySQL schema');
    } catch (error) {
      console.warn('MySQL connection failed, using SQLite only:', error);
      db = sqliteDb;
    }
  } else {
    console.log('Using SQLite database');
    db = sqliteDb;
  }
})();

// Initialize with SQLite by default
db = sqliteDb;

export { db, mysqlDb, sqliteDb, hasBothDatabases };
