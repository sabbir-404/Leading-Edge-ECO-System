const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const projectDir = path.join(roaming, 'LE-SOFT', 'development-supabase');
const supabaseDir = path.join(projectDir, 'supabase');
const migrationsDir = path.join(supabaseDir, 'migrations');
const manifestPath = path.join(supabaseDir, 'development-migrations.json');
const sourceDir = path.join(root, 'supabase', 'migrations');
const excludedMigrations = new Set(['009_reset_database.sql']);
const legacyAdminSeedMarker = '-- Default Admin User (password: admin — change immediately!)';

function fail(message) {
    console.error(message);
    process.exit(1);
}

function sourceMigrations() {
    return fs.readdirSync(sourceDir)
        .filter((name) => /^\d{3,14}_[a-z0-9_-]+\.sql$/i.test(name))
        .filter((name) => !excludedMigrations.has(name))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function prepareMigration(name, source) {
    let sql = fs.readFileSync(path.join(sourceDir, name), 'utf8');
    if (name === '001_initial_schema.sql') {
        const markerAt = sql.indexOf(legacyAdminSeedMarker);
        if (markerAt < 0) fail('The legacy development admin seed changed; refusing to copy an unreviewed credential seed.');
        sql = `${sql.slice(0, markerAt).trimEnd()}\n`;
        if (/password_hash\s*,\s*full_name[\s\S]{0,160}'admin'\s*,\s*'admin'/i.test(sql)) {
            fail('The development schema still contains a plaintext administrator seed.');
        }
    }
    return sql;
}

function buildManifest(files) {
    return files.map((file, index) => {
        const version = String(20261028000001 + index);
        const sql = prepareMigration(file, sourceDir);
        return {
            source: file,
            version,
            generated: `${version}_${file.replace(/^\d{3,14}_/i, '')}`,
            sha256: crypto.createHash('sha256').update(sql).digest('hex'),
            sql,
        };
    });
}

function safeWriteSnapshot(files) {
    if (fs.existsSync(manifestPath)) {
        let existing;
        try { existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { fail('The local development migration manifest is unreadable; refusing to overwrite it.'); }
        if (existing.projectId !== 'le-soft-development' || !Array.isArray(existing.migrations)) {
            fail('The local development migration manifest does not match this isolated project; refusing to overwrite it.');
        }

        const sourceSet = new Set(files);
        const savedSet = new Set(existing.migrations.map(({ source }) => source));
        const sourceByName = new Map(files.map((name) => [name, prepareMigration(name)]));
        let manifestChanged = false;
        for (const saved of existing.migrations) {
            const sourceSql = sourceByName.get(saved.source);
            if (!sourceSet.has(saved.source) || !sourceSql) {
                fail(`A migration already recorded in the local development database is missing: ${saved.source}. Its data is preserved at ${projectDir}.`);
            }
            const hash = crypto.createHash('sha256').update(sourceSql).digest('hex');
            let generatedPath = path.join(migrationsDir, saved.generated);
            if (!fs.existsSync(generatedPath)) {
                // Recover a previously relocated file only by an exact content
                // checksum; never infer or edit the database's migration log.
                const matchingFiles = fs.readdirSync(migrationsDir).filter((name) => {
                    const candidatePath = path.join(migrationsDir, name);
                    return /^\d{14}_.+\.sql$/i.test(name)
                        && crypto.createHash('sha256').update(fs.readFileSync(candidatePath)).digest('hex') === saved.sha256;
                });
                if (matchingFiles.length !== 1) {
                    fail(`A migration already recorded in the local development database changed: ${saved.source}. Preserve its schema history and add a new forward migration instead.`);
                }
                saved.generated = matchingFiles[0];
                saved.version = matchingFiles[0].match(/^(\d{14})_/)[1];
                generatedPath = path.join(migrationsDir, saved.generated);
                manifestChanged = true;
            }
            if (hash !== saved.sha256
                || crypto.createHash('sha256').update(fs.readFileSync(generatedPath)).digest('hex') !== saved.sha256) {
                fail(`A migration already recorded in the local development database changed: ${saved.source}. Preserve its schema history and add a new forward migration instead.`);
            }
        }

        // Older development manifests did not store `version`, while an
        // interrupted first run could also leave a generated migration with
        // a timestamp already used by the first schema migration. Recover the
        // timestamp from each generated filename and relocate only the
        // duplicate generated migration (never rewrite database history).
        const usedVersions = new Set();
        let highestVersion = 20261028000000;
        for (const saved of existing.migrations) {
            const generatedMatch = String(saved.generated || '').match(/^(\d{14})_(.+)$/);
            if (!generatedMatch) fail(`A local generated migration has an invalid filename: ${saved.generated || '(missing)'}.`);
            let version = Number(saved.version) || Number(generatedMatch[1]);
            const generatedPath = path.join(migrationsDir, saved.generated);

            if (usedVersions.has(version)) {
                const sourceSql = sourceByName.get(saved.source);
                const expectedHash = crypto.createHash('sha256').update(sourceSql).digest('hex');
                if (expectedHash !== saved.sha256 || !fs.existsSync(generatedPath)
                    || crypto.createHash('sha256').update(fs.readFileSync(generatedPath)).digest('hex') !== expectedHash) {
                    fail(`A duplicate local migration timestamp cannot be repaired safely: ${saved.generated}. Its file or source checksum differs.`);
                }

                do {
                    version = Math.max(highestVersion, 20261028000000) + 1;
                    highestVersion = version;
                    saved.generated = `${version}_${generatedMatch[2]}`;
                } while (fs.existsSync(path.join(migrationsDir, saved.generated)));
                fs.renameSync(generatedPath, path.join(migrationsDir, saved.generated));
                saved.version = String(version);
                manifestChanged = true;
                usedVersions.add(version);
                continue;
            }

            if (String(saved.version || '') !== String(version)) manifestChanged = true;
            saved.version = String(version);
            usedVersions.add(version);
            highestVersion = Math.max(highestVersion, version);
        }

        const additions = files.filter((name) => !savedSet.has(name));
        let nextVersion = highestVersion + 1;
        for (const source of additions) {
            let version = String(nextVersion++);
            let generated = `${version}_${source.replace(/^\d{3,14}_/i, '')}`;
            while (usedVersions.has(Number(version)) || fs.existsSync(path.join(migrationsDir, generated))) {
                version = String(nextVersion++);
                generated = `${version}_${source.replace(/^\d{3,14}_/i, '')}`;
            }
            const sql = sourceByName.get(source);
            fs.writeFileSync(path.join(migrationsDir, generated), sql, 'utf8');
            existing.migrations.push({
                source,
                version,
                generated,
                sha256: crypto.createHash('sha256').update(sql).digest('hex'),
            });
            usedVersions.add(Number(version));
        }
        if (additions.length || manifestChanged) fs.writeFileSync(manifestPath, JSON.stringify(existing, null, 2), 'utf8');
        return;
    }

    const hasExistingProjectFiles = fs.existsSync(supabaseDir)
        && fs.readdirSync(supabaseDir).some((name) => name !== 'migrations');
    const hasExistingMigrations = fs.existsSync(migrationsDir) && fs.readdirSync(migrationsDir).length > 0;
    if (hasExistingProjectFiles || hasExistingMigrations) {
        fail(`A local Supabase project already exists without a development manifest at ${projectDir}; refusing to overwrite or reset it.`);
    }

    fs.mkdirSync(migrationsDir, { recursive: true });
    const sourceConfig = fs.readFileSync(path.join(root, 'supabase', 'config.toml'), 'utf8');
    const projectConfig = sourceConfig
        .replace(/^project_id\s*=\s*"[^"]+"/m, 'project_id = "le-soft-development"')
        .replace(/(^\[db\.migrations\][\s\S]*?^enabled\s*=\s*)false/m, '$1true')
        .replace(/(^\[db\.seed\][\s\S]*?^enabled\s*=\s*)true/m, '$1false');
    if (!/^project_id\s*=\s*"le-soft-development"/m.test(projectConfig)
        || !/^\[db\.migrations\]\s*\n(?:[^\n]*\n)*?enabled\s*=\s*true/m.test(projectConfig)) {
        fail('Could not create a safe isolated local Supabase configuration.');
    }
    fs.writeFileSync(path.join(supabaseDir, 'config.toml'), projectConfig, 'utf8');

    const currentManifest = buildManifest(files);
    for (const migration of currentManifest) {
        fs.writeFileSync(path.join(migrationsDir, migration.generated), migration.sql, 'utf8');
    }
    fs.writeFileSync(manifestPath, JSON.stringify({
        projectId: 'le-soft-development',
        createdAt: new Date().toISOString(),
        excludedMigrations: [...excludedMigrations],
        migrations: currentManifest.map(({ source, generated, sha256 }) => ({ source, generated, sha256 })),
    }, null, 2), 'utf8');
}

if (!fs.existsSync(path.join(root, 'supabase', 'config.toml')) || !fs.existsSync(sourceDir)) {
    fail('The project Supabase config and migrations are required to prepare development services.');
}

safeWriteSnapshot(sourceMigrations());
process.stdout.write(projectDir);
