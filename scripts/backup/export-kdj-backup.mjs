import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TABLE_MANIFEST_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tables.json');
const EXPECTED_PROJECT_REF = 'faoxkegwhpcuubtiserj';
const PAGE_SIZE = 500;
const LEAD_RETENTION_BACKUP_RPC_TABLES = new Set([
  'kdj_lead_retention_batches',
  'kdj_lead_retention_batch_items',
  'kdj_lead_retention_legal_holds',
  'kdj_lead_retention_suppressions',
  'kdj_lead_retention_storage_queue',
  'kdj_lead_retention_deletion_log',
  'kdj_lead_retention_events'
]);
const LEAD_RETENTION_BACKUP_RPC = 'kdj_backup_export_lead_retention_rows_v1';
const STORAGE_PAGE_SIZE = 100;

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Missing required environment variable: ' + name);
  return value;
}

function safeOutputPath(root, segments) {
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\') || segment.includes('\0'))) {
    throw new Error('Unsafe Storage object path encountered.');
  }
  const target = path.resolve(root, ...segments);
  const prefix = path.resolve(root) + path.sep;
  if (!target.startsWith(prefix)) throw new Error('Storage object path escaped the backup directory.');
  return target;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function assertNoAuthUsers(supabase) {
  const { data, error } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
  if (error) throw new Error('Supabase Auth user inventory failed: ' + error.message);
  const firstPage = data?.users || [];
  if (firstPage.length > 0) {
    throw new Error('Auth users now exist. This backup profile deliberately fails closed until Auth-user backup/restore is explicitly added.');
  }
  return 0;
}

async function exportTable(supabase, table, root) {
  const filePath = path.join(root, 'database', table.name + '.json');
  const tempPath = filePath + '.tmp';
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const handle = await fs.open(tempPath, 'w');
  let rowCount = 0;
  let offset = 0;
  let firstRow = true;
  const useBackupRpc = LEAD_RETENTION_BACKUP_RPC_TABLES.has(table.name);

  try {
    await handle.write('[');
    while (true) {
      let data;
      let error;

      if (useBackupRpc) {
        ({ data, error } = await supabase.rpc(LEAD_RETENTION_BACKUP_RPC, {
          p_table_name: table.name,
          p_offset: offset,
          p_limit: PAGE_SIZE
        }));
      } else {
        let query = supabase.from(table.name).select('*');
        for (const key of table.primary_key) {
          query = query.order(key, { ascending: true });
        }
        ({ data, error } = await query.range(offset, offset + PAGE_SIZE - 1));
      }

      if (error) {
        if (!useBackupRpc && table.optional_until_retention_migration && ['PGRST205', '42P01'].includes(error.code)) {
          await handle.close();
          await fs.rm(tempPath, { force: true });
          return { name: table.name, status: 'NOT_YET_MIGRATED', rows: 0 };
        }
        throw new Error(
          'Table export failed for ' + table.name + ': ' +
          (error.code || 'NO_CODE') + ' - ' + error.message
        );
      }

      for (const row of data || []) {
        if (!firstRow) await handle.write(',');
        await handle.write(JSON.stringify(row));
        firstRow = false;
        rowCount += 1;
      }

      if (!data || data.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }

    await handle.write(']\n');
    await handle.close();
    await fs.rename(tempPath, filePath);
    return { name: table.name, status: 'EXPORTED', rows: rowCount };
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function listAllBucketObjects(storage, bucketId, prefix = '') {
  const objects = [];
  for (let offset = 0; ; offset += STORAGE_PAGE_SIZE) {
    const { data, error } = await storage.from(bucketId).list(prefix, {
      limit: STORAGE_PAGE_SIZE,
      offset,
      sortBy: { column: 'name', order: 'asc' }
    });
    if (error) throw new Error('Storage list failed for ' + bucketId + '/' + prefix + ': ' + error.message);

    const entries = data || [];
    for (const entry of entries) {
      const objectPath = prefix ? prefix + '/' + entry.name : entry.name;
      if (!entry.id && !entry.metadata) {
        const nested = await listAllBucketObjects(storage, bucketId, objectPath);
        objects.push(...nested);
      } else {
        objects.push({
          path: objectPath,
          id: entry.id || null,
          metadata: entry.metadata || null,
          created_at: entry.created_at || null,
          updated_at: entry.updated_at || null,
          last_accessed_at: entry.last_accessed_at || null,
          user_metadata: entry.user_metadata || null
        });
      }
    }

    if (entries.length < STORAGE_PAGE_SIZE) break;
  }
  return objects;
}

async function exportStorage(supabase, root) {
  const { data: buckets, error } = await supabase.storage.listBuckets();
  if (error) throw new Error('Storage bucket inventory failed: ' + error.message);

  const bucketInventory = [];
  for (const bucket of buckets || []) {
    const objects = await listAllBucketObjects(supabase.storage, bucket.id);
    const objectInventory = [];

    for (const object of objects) {
      const { data, error: downloadError } = await supabase.storage
        .from(bucket.id)
        .download(object.path);
      if (downloadError) {
        throw new Error('Storage download failed for ' + bucket.id + '/' + object.path + ': ' + downloadError.message);
      }

      const fileBuffer = Buffer.from(await data.arrayBuffer());
      const segments = object.path.split('/');
      const targetPath = safeOutputPath(root, ['storage', bucket.id, ...segments]);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, fileBuffer);

      objectInventory.push({
        ...object,
        size_bytes: fileBuffer.length,
        sha256: sha256(fileBuffer)
      });
    }

    bucketInventory.push({
      id: bucket.id,
      name: bucket.name,
      public: Boolean(bucket.public),
      file_size_limit: bucket.fileSizeLimit ?? bucket.file_size_limit ?? null,
      allowed_mime_types: bucket.allowedMimeTypes ?? bucket.allowed_mime_types ?? null,
      objects: objectInventory.length,
      object_inventory: objectInventory
    });
  }

  return bucketInventory;
}

async function migrationInventory() {
  const folder = path.join(REPO_ROOT, 'supabase', 'migrations');
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const migrations = [];
  for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith('.sql')).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(folder, entry.name);
    const buffer = await fs.readFile(file);
    migrations.push({ name: entry.name, sha256: sha256(buffer), size_bytes: buffer.length });
  }
  return migrations;
}

async function main() {
  const outputDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'kdj-backup-export-' + process.pid));
  const supabaseUrl = process.env.SUPABASE_URL?.trim() || requiredEnv('NEXT_PUBLIC_SUPABASE_URL');
  const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
  const projectUrl = new URL(supabaseUrl);
  if (projectUrl.hostname !== EXPECTED_PROJECT_REF + '.supabase.co') {
    throw new Error('Refusing to export unexpected Supabase project: ' + projectUrl.hostname);
  }

  const tableManifest = JSON.parse(await fs.readFile(TABLE_MANIFEST_PATH, 'utf8'));
  if (tableManifest.source_project_ref !== EXPECTED_PROJECT_REF || tableManifest.version !== 1) {
    throw new Error('Backup table manifest is not for the configured Production project.');
  }

  const resolvedOutput = path.resolve(outputDir);
  const repoPrefix = REPO_ROOT + path.sep;
  if (resolvedOutput === REPO_ROOT || resolvedOutput.startsWith(repoPrefix)) {
    throw new Error('Refusing to write plaintext backup files inside the repository checkout.');
  }
  await fs.mkdir(resolvedOutput, { recursive: true });
  if ((await fs.readdir(resolvedOutput)).length > 0) {
    throw new Error('Backup output directory must be empty; existing files will not be removed.');
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false
    },
    global: { headers: { 'x-kdj-backup-agent': 'kdj-application-backup/1' } }
  });

  const authUsers = await assertNoAuthUsers(supabase);
  const tableResults = [];
  for (const table of tableManifest.tables) {
    if (table.backup_exclude_reason) {
      tableResults.push({
        name: table.name,
        status: 'EXCLUDED_BY_POLICY',
        rows: 0,
        reason: table.backup_exclude_reason
      });
      continue;
    }
    tableResults.push(await exportTable(supabase, table, outputDir));
  }

  const storageBuckets = await exportStorage(supabase, outputDir);
  const migrations = await migrationInventory();
  const exportedTables = tableResults.filter((item) => item.status === 'EXPORTED');
  const skippedTables = tableResults.filter((item) => item.status === 'NOT_YET_MIGRATED');
  const excludedTables = tableResults.filter((item) => item.status === 'EXCLUDED_BY_POLICY');

  const manifest = {
    backup_format: 'KDJ_APPLICATION_DATA_V1',
    source_project_ref: EXPECTED_PROJECT_REF,
    exported_at: new Date().toISOString(),
    scope: {
      database_schema: 'public',
      auth_users: authUsers,
      auth_user_backup_supported: false,
      storage_buckets: storageBuckets.map((bucket) => bucket.id),
      migrations: migrations.length
    },
    summary: {
      public_tables_exported: exportedTables.length,
      public_tables_skipped_not_yet_migrated: skippedTables.length,
      public_tables_excluded_by_policy: excludedTables.length,
      rows_exported: exportedTables.reduce((sum, item) => sum + item.rows, 0),
      storage_objects_exported: storageBuckets.reduce((sum, bucket) => sum + bucket.objects, 0),
      storage_bytes_exported: storageBuckets.reduce((sum, bucket) => sum + bucket.object_inventory.reduce((bytes, object) => bytes + object.size_bytes, 0), 0)
    },
    tables: tableResults,
    storage: storageBuckets,
    migrations
  };

  await writeJson(path.join(outputDir, 'manifest.json'), manifest);
  console.log(JSON.stringify({
    status: 'BACKUP_EXPORT_COMPLETE',
    public_tables: manifest.summary.public_tables_exported,
    rows: manifest.summary.rows_exported,
    storage_buckets: storageBuckets.length,
    storage_objects: manifest.summary.storage_objects_exported,
    storage_bytes: manifest.summary.storage_bytes_exported,
    migrations: migrations.length,
    optional_tables_not_yet_migrated: skippedTables.length,
    ephemeral_tables_excluded_by_policy: excludedTables.length
  }));
}

main().catch((error) => {
  console.error('KDJ backup export failed: ' + error.message);
  process.exitCode = 1;
});
