import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { serverDataPath } from '../config/paths';

let db: Database.Database | null = null;

export function getDbPath(): string {
  const custom = process.env.PSYQA_DB_PATH;
  if (custom === ':memory:') return ':memory:';
  if (custom) return path.resolve(custom);
  return serverDataPath('psyqa.db');
}

export function getDb(): Database.Database {
  if (db) return db;
  const dbPath = getDbPath();
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 8000');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  runMigrations(db);
  return db;
}

function initSchema(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_username ON accounts(username);

    CREATE TABLE IF NOT EXISTS dialogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      dialog_time TEXT NOT NULL,
      user_text TEXT NOT NULL,
      bot_text TEXT NOT NULL,
      summary TEXT NOT NULL,
      report TEXT,
      psych_json TEXT,
      portrait_json TEXT,
      UNIQUE(user_id, dialog_time)
    );
    CREATE INDEX IF NOT EXISTS idx_dialogs_user ON dialogs(user_id, dialog_time);

    CREATE TABLE IF NOT EXISTS dialog_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      summary_time TEXT NOT NULL,
      summary TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_summaries_user ON dialog_summaries(user_id);

    CREATE TABLE IF NOT EXISTS school_alerts (
      id TEXT PRIMARY KEY,
      data_json TEXT NOT NULL,
      org_id TEXT,
      status TEXT,
      student_id TEXT,
      created_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_org_status ON school_alerts(org_id, status);

    CREATE TABLE IF NOT EXISTS vector_documents (
      id TEXT PRIMARY KEY,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding_json TEXT
    );

    CREATE TABLE IF NOT EXISTS session_feedback (
      user_id TEXT NOT NULL,
      dialog_time TEXT NOT NULL,
      rating INTEGER,
      helpful INTEGER,
      comment TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, dialog_time)
    );

    -- LLM Wiki：离线生成的按主题聚合知识页，独立于 mental_dataset / vector_documents
    CREATE TABLE IF NOT EXISTS wiki_documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL,
      sections_json TEXT NOT NULL,
      related_json TEXT NOT NULL DEFAULT '[]',
      sources_json TEXT NOT NULL DEFAULT '[]',
      embedding_json TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      model TEXT,
      prompt_hash TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_category_status ON wiki_documents(category, status);

    CREATE TABLE IF NOT EXISTS user_profile (
      user_id TEXT PRIMARY KEY,
      session_count INTEGER NOT NULL DEFAULT 0,
      feedback_count INTEGER NOT NULL DEFAULT 0,
      avg_rating REAL,
      helpful_rate REAL,
      profile_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_agent_profile (
      user_id TEXT PRIMARY KEY,
      basic_json TEXT,
      emotion_timeline_json TEXT NOT NULL DEFAULT '[]',
      intervention_json TEXT,
      agent_system_prompt TEXT,
      agent_phase TEXT NOT NULL DEFAULT 'collect',
      first_dialog_at TEXT,
      monthly_summaries_json TEXT NOT NULL DEFAULT '[]',
      annual_reports_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_dialog_vectors (
      user_id TEXT NOT NULL,
      dialog_time TEXT NOT NULL,
      chroma_id TEXT NOT NULL,
      collection_name TEXT NOT NULL,
      month TEXT,
      emotion TEXT,
      trigger_tag TEXT,
      content_preview TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, dialog_time)
    );


    CREATE TABLE IF NOT EXISTS training_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      training_type TEXT NOT NULL CHECK (training_type IN ('emotion', 'stress', 'cbt', 'affirmation', 'sleep')),
      status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed')),
      answers_json TEXT NOT NULL DEFAULT '{}',
      current_step INTEGER NOT NULL DEFAULT 0 CHECK (current_step >= 0),
      feedback_json TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_training_sessions_user_started
      ON training_sessions(user_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_training_sessions_user_status
      ON training_sessions(user_id, status);

    CREATE TABLE IF NOT EXISTS mood_checkins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      mood TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mood_checkins_user
      ON mood_checkins(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS diary_entries (
      user_id TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, entry_date)
    );

    CREATE TABLE IF NOT EXISTS wellness_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'custom',
      done_dates TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_wellness_tasks_user
      ON wellness_tasks(user_id, archived);

    CREATE TABLE IF NOT EXISTS user_facts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      fact TEXT NOT NULL,
      category TEXT NOT NULL,
      confidence TEXT NOT NULL,
      occurrences INTEGER NOT NULL DEFAULT 1,
      source_dialog_times TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_facts_user ON user_facts(user_id, status);

    CREATE TABLE IF NOT EXISTS user_fact_distill_state (
      user_id TEXT PRIMARY KEY,
      last_distill_at TEXT,
      distilled_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS user_journals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      mood_tag TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      risk_flagged INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_user_journals_user ON user_journals(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS drift_bottles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id TEXT NOT NULL,
      body TEXT NOT NULL,
      mood_tag TEXT,
      status TEXT NOT NULL DEFAULT 'pooled',
      created_at TEXT NOT NULL,
      picked_at TEXT,
      picked_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_drift_bottles_pool ON drift_bottles(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_drift_bottles_sender ON drift_bottles(sender_id, created_at);

    CREATE TABLE IF NOT EXISTS bottle_picks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      bottle_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bottle_picks_user ON bottle_picks(user_id, created_at);

    CREATE TABLE IF NOT EXISTS trend_terms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'event',
      explanation TEXT NOT NULL DEFAULT '',
      example TEXT,
      source TEXT,
      week_key TEXT NOT NULL,
      heat INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(term, kind)
    );
    CREATE INDEX IF NOT EXISTS idx_trend_terms_status_week
      ON trend_terms(status, week_key, heat DESC);
  `);
}

// 版本化迁移：v1 = 上方基线（全部 CREATE IF NOT EXISTS，幂等）。
// 之后的 schema 变更只追加 MIGRATIONS 条目，不再直接改基线。
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS revoked_sessions (
        jti TEXT PRIMARY KEY,
        revoked_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_revoked_sessions_exp
        ON revoked_sessions(expires_at);
    `
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS wellbeing_checkins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        mood TEXT NOT NULL DEFAULT '',
        stress INTEGER,
        sleep_hours REAL,
        energy INTEGER,
        event_text TEXT NOT NULL DEFAULT '',
        skipped INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_wellbeing_checkins_user
        ON wellbeing_checkins(user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS support_plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        week_of TEXT NOT NULL,
        goal_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        source TEXT NOT NULL DEFAULT 'manual',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_support_plans_user
        ON support_plans(user_id, week_of);

      CREATE TABLE IF NOT EXISTS plan_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL REFERENCES support_plans(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        action_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        done_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plan_actions_plan ON plan_actions(plan_id, day);
      CREATE INDEX IF NOT EXISTS idx_plan_actions_user ON plan_actions(user_id, day);

      CREATE TABLE IF NOT EXISTS practice_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref_id INTEGER,
        outcome TEXT NOT NULL DEFAULT 'done',
        logged_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_practice_logs_user
        ON practice_logs(user_id, logged_at DESC);

      CREATE TABLE IF NOT EXISTS reflections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        line1 TEXT NOT NULL DEFAULT '',
        line2 TEXT NOT NULL DEFAULT '',
        line3 TEXT NOT NULL DEFAULT '',
        helped TEXT NOT NULL DEFAULT '',
        not_helped TEXT NOT NULL DEFAULT '',
        adjust_note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reflections_user
        ON reflections(user_id, scope, created_at DESC);

      CREATE TABLE IF NOT EXISTS progress_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        period TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(user_id, period)
      );

      CREATE TABLE IF NOT EXISTS safety_plans (
        user_id TEXT PRIMARY KEY,
        contacts_json TEXT NOT NULL DEFAULT '[]',
        coping_json TEXT NOT NULL DEFAULT '[]',
        warning_signs_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS resource_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        source_ref TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_resource_items_kind
        ON resource_items(kind, active);
    `
  },
  {
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS campuses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending','disabled')),
        timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        data_region TEXT NOT NULL DEFAULT 'cn',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS campus_configs (
        campus_id TEXT PRIMARY KEY REFERENCES campuses(id),
        center_name TEXT NOT NULL DEFAULT '',
        center_hours_json TEXT NOT NULL DEFAULT '{}',
        crisis_route_json TEXT NOT NULL DEFAULT '{}',
        theme_pack_ids_json TEXT NOT NULL DEFAULT '[]',
        version TEXT NOT NULL DEFAULT '1',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      INSERT OR IGNORE INTO campuses (id, name, status) VALUES ('uibe', '对外经济贸易大学', 'active');
      INSERT OR IGNORE INTO campus_configs (campus_id, center_name, crisis_route_json, version)
        VALUES ('uibe', '', '{"mode":"fallback_national","note":"campus center info pending official confirmation"}', '2026-11-27');

      ALTER TABLE mood_checkins ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE wellbeing_checkins ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE support_plans ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE plan_actions ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE practice_logs ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE reflections ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE progress_snapshots ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE safety_plans ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE user_facts ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';
      ALTER TABLE resource_items ADD COLUMN campus_id TEXT NOT NULL DEFAULT 'uibe';

      CREATE INDEX IF NOT EXISTS idx_wellbeing_checkins_user_campus
        ON wellbeing_checkins(user_id, campus_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_support_plans_user_campus
        ON support_plans(user_id, campus_id, status);
    `
  },
  {
    version: 5,
    sql: `
      ALTER TABLE wellbeing_checkins ADD COLUMN valence INTEGER;
      ALTER TABLE wellbeing_checkins ADD COLUMN emotion_words TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE wellbeing_checkins ADD COLUMN wheel_version TEXT;
    `
  },
  {
    version: 6,
    sql: `
      ALTER TABLE accounts ADD COLUMN glow_enabled INTEGER NOT NULL DEFAULT 1;
    `
  },
  {
    version: 7,
    sql: `
      CREATE TABLE IF NOT EXISTS theme_packs (
        id TEXT PRIMARY KEY,
        campus_id TEXT NOT NULL,
        theme_key TEXT NOT NULL,
        title TEXT NOT NULL,
        normalizing_copy TEXT NOT NULL,
        micro_actions_json TEXT NOT NULL DEFAULT '[]',
        resource_json TEXT NOT NULL DEFAULT '{}',
        window_start TEXT,
        window_end TEXT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','published','archived')),
        version INTEGER NOT NULL DEFAULT 1,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_theme_packs_campus ON theme_packs(campus_id, status);

      CREATE TABLE IF NOT EXISTS theme_pack_optins (
        user_id TEXT NOT NULL,
        pack_id TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, pack_id)
      );

      CREATE TABLE IF NOT EXISTS theme_pack_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pack_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_campus TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      INSERT OR IGNORE INTO theme_packs (id, campus_id, theme_key, title, normalizing_copy, micro_actions_json, resource_json, window_start, window_end, status, version, created_at, updated_at) VALUES
      ('uibe-autumn-recruitment', 'uibe', 'autumn_recruitment', '秋招与实习季',
       '秋招季投简历、等结果、面试连轴转，感到疲惫和不确定的人很多——这些感受很常见，不代表你不够好。',
       '["每天挑一个固定时段查看招聘消息，其余时间让它休息","面试前做三次慢呼吸，吸气四拍、呼气六拍"]',
       '{"title":"正念呼吸放松练习","body":"跟着节奏做几分钟慢呼吸，面试或等结果前都可以用。","sourceRef":"psyqa-resource:breathing-exercise"}',
       '2026-09-01', '2026-11-30', 'draft', 1, datetime('now'), datetime('now')),
      ('uibe-finals-week', 'uibe', 'finals_week', '期末周陪伴',
       '期末周任务密、节奏紧，很多人都会有睡不够、心里发紧的时候——这是压力下的常见反应，慢慢来，一件一件就好。',
       '["睡前十分钟放下手机，给大脑一个下班的信号","把复习任务切成二十五分钟的小块，一次只做一块"]',
       '{"title":"纸上头脑清空练习","body":"睡前把脑子里转的事写在纸上，明天再处理。","sourceRef":"psyqa-resource:brain-dump"}',
       '2026-12-10', '2027-01-20', 'draft', 1, datetime('now'), datetime('now'));
    `
  },
  {
    version: 8,
    sql: `
      CREATE TABLE IF NOT EXISTS bottle_responses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bottle_id INTEGER NOT NULL REFERENCES drift_bottles(id),
        responder_id TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bottle_responses_bottle ON bottle_responses(bottle_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_bottle_responses_responder ON bottle_responses(responder_id, created_at);
    `
  },
  {
    version: 9,
    sql: `
      CREATE TABLE IF NOT EXISTS user_memory_control (
        user_id TEXT PRIMARY KEY,
        paused INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0,
        content_revision INTEGER NOT NULL DEFAULT 0,
        derived_revision INTEGER NOT NULL DEFAULT 0,
        derived_context TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_memory_items (
        user_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('edited', 'deleted')),
        content TEXT,
        original_digest TEXT NOT NULL,
        revision INTEGER NOT NULL,
        cleanup_pending INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(user_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS user_memory_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        item_id TEXT,
        action TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
    `
  },  {
    version: 10,
    sql: `
      CREATE TABLE IF NOT EXISTS user_memory_pauses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        after_dialog_id INTEGER NOT NULL,
        through_dialog_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_memory_pauses_user ON user_memory_pauses(user_id);
    `
  },
  {
    version: 11,
    sql: `
      ALTER TABLE user_facts ADD COLUMN source_refs_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE user_facts ADD COLUMN valid_from TEXT;
      ALTER TABLE user_facts ADD COLUMN valid_to TEXT;
      ALTER TABLE user_facts ADD COLUMN superseded_by TEXT;
      ALTER TABLE user_facts ADD COLUMN sensitivity TEXT NOT NULL DEFAULT 'normal';
      ALTER TABLE user_facts ADD COLUMN author TEXT NOT NULL DEFAULT 'system';
      ALTER TABLE user_facts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
      UPDATE user_facts SET source_refs_json = source_dialog_times WHERE source_refs_json = '[]';
      UPDATE user_facts SET valid_from = created_at WHERE valid_from IS NULL;
      UPDATE user_facts SET status = 'muted' WHERE status = 'archived';

      CREATE TABLE IF NOT EXISTS user_memory_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT,
        time_precision TEXT NOT NULL DEFAULT 'unknown',
        themes_json TEXT NOT NULL DEFAULT '[]',
        people_json TEXT NOT NULL DEFAULT '[]',
        source_refs_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'draft',
        author TEXT NOT NULL DEFAULT 'system',
        sensitivity TEXT NOT NULL DEFAULT 'normal',
        included_in_answer INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_events_user ON user_memory_events(user_id, status);
    `
  },
  {
    version: 12,
    sql: `
      CREATE TABLE IF NOT EXISTS user_memory_theme_pages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'theme',
        status TEXT NOT NULL DEFAULT 'draft',
        display_summary TEXT NOT NULL DEFAULT '',
        event_refs_json TEXT NOT NULL DEFAULT '[]',
        fact_refs_json TEXT NOT NULL DEFAULT '[]',
        sensitivity TEXT NOT NULL DEFAULT 'normal',
        revision INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_theme_pages_user ON user_memory_theme_pages(user_id, status);

      CREATE TABLE IF NOT EXISTS user_memory_portraits (
        user_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ready',
        trigger_reason TEXT,
        dirty_dimensions_json TEXT NOT NULL DEFAULT '[]',
        dimensions_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
    `
  },
  {
    version: 13,
    sql: `
      CREATE TABLE IF NOT EXISTS wiki_page_versions (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        sections_json TEXT NOT NULL DEFAULT '[]',
        related_json TEXT NOT NULL DEFAULT '[]',
        sources_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'draft',
        reviewer_id TEXT,
        reviewed_at TEXT,
        published_at TEXT,
        content_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE(page_id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_wiki_versions_page ON wiki_page_versions(page_id, status);
      INSERT OR IGNORE INTO wiki_page_versions
        (id, page_id, version, title, category, summary, sections_json, related_json, sources_json, status, reviewer_id, published_at, content_hash, created_at)
        SELECT 'legacy:' || id, id, 1, title, category, summary, sections_json, related_json, sources_json, 'published', 'legacy_import', updated_at, prompt_hash, updated_at
        FROM wiki_documents WHERE status = 'published';

      CREATE TABLE IF NOT EXISTS answer_citations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        dialog_time TEXT NOT NULL,
        citations_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        UNIQUE(user_id, dialog_time)
      );
    `
  },
  {
    version: 14,
    sql: `
      UPDATE user_facts SET category = 'recent' WHERE category = 'context';
      ALTER TABLE wiki_page_versions ADD COLUMN publish_scope TEXT NOT NULL DEFAULT 'school';
      ALTER TABLE wiki_page_versions ADD COLUMN expires_at TEXT;

      CREATE TABLE IF NOT EXISTS wiki_feedback (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        user_id TEXT NOT NULL,
        helpful INTEGER NOT NULL,
        comment TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_wiki_feedback_page ON wiki_feedback(page_id, status);
    `
  },
  {
    version: 15,
    sql: `
      CREATE TABLE IF NOT EXISTS user_memory_narrative_versions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        page_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        sections_json TEXT NOT NULL,
        source_ids_json TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        stale INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        confirmed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_narrative_page ON user_memory_narrative_versions(user_id, page_id, version);
    `
  },
];

export const CURRENT_SCHEMA_VERSION = 1 + MIGRATIONS.length;

export function getSchemaVersion(): number {
  const v = getMeta('schema_version');
  return v ? Number(v) : 1;
}

// SQLite 不支持 ALTER TABLE ADD COLUMN IF NOT EXISTS。
// 当数据库处于"列已存在但 schema_version 未推进"的半迁移状态时（例如中途崩溃或手工加过列），
// 直接重跑迁移会因 duplicate column name 整体回滚，导致版本永远卡旧。
// 这里在执行前剔除那些目标列已经存在的 ADD COLUMN 语句，保证迁移幂等。
function stripAppliedAlterColumns(database: Database.Database, sql: string): string {
  return sql.replace(
    /ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)[^;]*;/gi,
    (match, table: string, column: string) => {
      const cols = database
        .prepare(`PRAGMA table_info(${table})`)
        .all() as Array<{ name: string }>;
      return cols.some((c) => c.name === column) ? '' : match;
    }
  );
}

function runMigrations(database: Database.Database): void {
  const row = database
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get() as { value: string } | undefined;
  let current = row ? Number(row.value) : 1;
  const setVersion = database.prepare(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)"
  );
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    database.transaction(() => {
      database.exec(stripAppliedAlterColumns(database, m.sql));
      setVersion.run(String(m.version));
    })();
    current = m.version;
  }
}

export function getMeta(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  getDb().prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
