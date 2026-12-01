/**
 * `pnpm --filter @astro-soul/api run grants:diagnose` — «на каких данных стоят
 * права, которые никто не может использовать».
 *
 * Зачем. В итерации 47 право на разбор получило два состояния: занято
 * (`report_id`, `consumed_at IS NULL`) и израсходовано (`consumed_at IS NOT
 * NULL`). Миграция 0041 добавила `report_id` **после** того, как часть прав уже
 * была погашена по-старому — без ссылки на разбор. Такие строки живут, но
 * сказать по ним «за какой разбор заплачено» нельзя, и в логе успешного
 * погашения они выглядят как `report_grant_not_claimed` (сервис честно пишет
 * «право не занимал»).
 *
 * Агент итерации 48 написал, что на живых данных это не сверялось. Скрипт
 * ровно это и делает: **читает** и печатает, ничего не меняя. Автоматическая
 * доразметка `report_id` была бы выдумкой — по строке права невозможно узнать,
 * какой из заказов человека она закрывала, если заказов было несколько.
 *
 * Что печатает:
 *   1. **Права по состояниям** — сколько строк свободно, занято, израсходовано
 *      (по видам `single_report` / `single_compat` / `all_access`).
 *   2. **Погашенные без разбора** (`consumed_at IS NOT NULL AND report_id IS
 *      NULL`) — те самые «до 0041». Сколько их и у каких пользователей
 *      (uuid пользователя, без ПДн: телеграм-id и имена не печатаются).
 *   3. **Занятые мёртвым заказом** (`report_id` есть, `consumed_at` пуст, а
 *      заказ `failed`/`refunded`) — права, которые реапер не вернул (например,
 *      упал между `fail` и `releaseClaim`). Это же число — «сколько денег
 *      вернёт реапер, если запустить его сейчас».
 *   4. **Занятые живым заказом** (`queued/planning/writing` дольше
 *      `STALE_REPORT_MINUTES`) — кандидаты реапера прямо в этот момент.
 *
 * Режимы: `--json` — машиночитаемый вывод. Код возврата: 0 — БД прочиталась
 * (даже если цифры «плохие»: это отчёт, а не проверка), 1 — БД недоступна.
 */
import path from 'node:path';
import { Pool } from 'pg';
import { loadEnv } from '../src/config/env';
import { DbService } from '../src/db/db.service';

export interface GrantsDiagnoseOptions {
  readonly json: boolean;
}

export interface GrantStateCount {
  readonly kind: string;
  readonly state: 'free' | 'claimed' | 'consumed';
  readonly total: number;
}

export interface LegacySettledRow {
  readonly user_id: string;
  readonly grants: number;
  readonly kinds: string;
  readonly newest: string;
}

export interface GrantsReport {
  readonly version: string;
  readonly states: readonly GrantStateCount[];
  /** Погашено до 0041: `consumed_at` есть, `report_id` нет. */
  readonly settled_without_report: {
    readonly total: number;
    readonly users: number;
    readonly top: readonly LegacySettledRow[];
  };
  /** Право занято заказом, который уже мёртв: возвращать должен был провал. */
  readonly claimed_by_dead_report: {
    readonly total: number;
    readonly users: number;
    readonly by_status: readonly { readonly status: string; readonly total: number }[];
  };
  /** Право занято заказом, который молчит дольше порога реапера. */
  readonly claimed_by_stale_report: {
    readonly threshold_minutes: number;
    readonly total: number;
    readonly users: number;
  };
}

export function parseArgs(argv: readonly string[]): GrantsDiagnoseOptions {
  const options = { json: false };

  for (const arg of argv) {
    switch (arg) {
      case '--json':
        options.json = true;
        break;
      default:
        throw new Error(`неизвестный аргумент: ${arg}`);
    }
  }

  return options;
}

export interface GrantsDiagnoseCtx {
  readonly db: DbService;
  readonly staleMinutes: number;
}

/**
 * Чтение без записи — экспортируется ради теста: `diagnose()` поднимает свой
 * пул и читает `process.env`, а тесту нужен контекст тестового приложения.
 */
export async function collect(ctx: GrantsDiagnoseCtx): Promise<GrantsReport> {
  const version = await ctx.db.queryOne<{ v: string }>('SELECT version() AS v');

  const states = await ctx.db.query<{ kind: string; state: string; total: string }>(
    `SELECT kind::text AS kind,
            CASE
              WHEN consumed_at IS NOT NULL THEN 'consumed'
              WHEN report_id IS NOT NULL THEN 'claimed'
              ELSE 'free'
            END AS state,
            count(*)::text AS total
       FROM grants
      GROUP BY 1, 2
      ORDER BY 1, 2`,
  );

  // Погашено до 0041: ссылки на разбор нет вовсе. `revoked_at` не в счёт —
  // отозванное право не «погашено», его просто отобрали.
  const legacy = await ctx.db.queryOne<{ total: string; users: string }>(
    `SELECT count(*)::text AS total, count(DISTINCT user_id)::text AS users
       FROM grants
      WHERE consumed_at IS NOT NULL AND report_id IS NULL AND revoked_at IS NULL`,
  );

  const legacyTop = await ctx.db.query<{
    user_id: string;
    grants: string;
    kinds: string;
    newest: Date;
  }>(
    `SELECT user_id::text AS user_id,
            count(*)::text AS grants,
            string_agg(DISTINCT kind::text, ',') AS kinds,
            max(consumed_at) AS newest
       FROM grants
      WHERE consumed_at IS NOT NULL AND report_id IS NULL AND revoked_at IS NULL
      GROUP BY user_id
      ORDER BY count(*) DESC, max(consumed_at) DESC
      LIMIT 20`,
  );

  // Право занято заказом, который уже не живёт: `releaseClaim` по нему либо не
  // вызывался (упавший процесс), либо не нашёл строку.
  const dead = await ctx.db.queryOne<{ total: string; users: string }>(
    `SELECT count(*)::text AS total, count(DISTINCT g.user_id)::text AS users
       FROM grants g
       JOIN reports r ON r.id = g.report_id
      WHERE g.consumed_at IS NULL
        AND g.revoked_at IS NULL
        AND r.status IN ('failed', 'refunded')`,
  );

  const deadByStatus = await ctx.db.query<{ status: string; total: string }>(
    `SELECT r.status::text AS status, count(*)::text AS total
       FROM grants g
       JOIN reports r ON r.id = g.report_id
      WHERE g.consumed_at IS NULL
        AND g.revoked_at IS NULL
        AND r.status IN ('failed', 'refunded')
      GROUP BY 1
      ORDER BY 1`,
  );

  const stale = await ctx.db.queryOne<{ total: string; users: string }>(
    `SELECT count(*)::text AS total, count(DISTINCT g.user_id)::text AS users
       FROM grants g
       JOIN reports r ON r.id = g.report_id
      WHERE g.consumed_at IS NULL
        AND g.revoked_at IS NULL
        AND r.status IN ('queued', 'planning', 'writing')
        AND r.updated_at < now() - make_interval(mins => $1)`,
    [ctx.staleMinutes],
  );

  return {
    version: version?.v ?? 'неизвестно',
    states: states.map((row) => ({
      kind: row.kind,
      state: row.state as GrantStateCount['state'],
      total: Number(row.total),
    })),
    settled_without_report: {
      total: Number(legacy?.total ?? '0'),
      users: Number(legacy?.users ?? '0'),
      top: legacyTop.map((row) => ({
        user_id: row.user_id,
        grants: Number(row.grants),
        kinds: row.kinds,
        newest: row.newest.toISOString(),
      })),
    },
    claimed_by_dead_report: {
      total: Number(dead?.total ?? '0'),
      users: Number(dead?.users ?? '0'),
      by_status: deadByStatus.map((row) => ({ status: row.status, total: Number(row.total) })),
    },
    claimed_by_stale_report: {
      threshold_minutes: ctx.staleMinutes,
      total: Number(stale?.total ?? '0'),
      users: Number(stale?.users ?? '0'),
    },
  };
}

export function formatReport(report: GrantsReport): string {
  const lines: string[] = [];

  lines.push('Права на разбор: где стоят');
  lines.push(`  Postgres: ${report.version}`);
  lines.push('');

  lines.push('По состояниям');
  if (report.states.length === 0) {
    lines.push('  строк нет');
  } else {
    for (const row of report.states) {
      lines.push(`  ${row.kind.padEnd(14)} ${row.state.padEnd(9)} ${String(row.total)}`);
    }
  }

  lines.push('');
  lines.push('Погашено без разбора (consumed_at есть, report_id нет; до миграции 0041)');
  lines.push(
    `  всего: ${String(report.settled_without_report.total)} у ${String(report.settled_without_report.users)} пользователей`,
  );
  for (const row of report.settled_without_report.top) {
    lines.push(`  ${row.user_id}  прав: ${String(row.grants)}  ${row.kinds}  последнее: ${row.newest}`);
  }
  if (report.settled_without_report.total === 0) {
    lines.push('  таких строк нет — доразмечать нечего');
  }

  lines.push('');
  lines.push('Занято мёртвым заказом (право вернуть должен был провал)');
  lines.push(
    `  всего: ${String(report.claimed_by_dead_report.total)} у ${String(report.claimed_by_dead_report.users)} пользователей`,
  );
  for (const row of report.claimed_by_dead_report.by_status) {
    lines.push(`  ${row.status}: ${String(row.total)}`);
  }

  lines.push('');
  lines.push(
    `Занято заказом, который молчит дольше ${String(report.claimed_by_stale_report.threshold_minutes)} мин`,
  );
  lines.push(
    `  всего: ${String(report.claimed_by_stale_report.total)} у ${String(report.claimed_by_stale_report.users)} пользователей (кандидаты stale_reports_reaper)`,
  );

  return lines.join('\n');
}

export async function diagnose(): Promise<GrantsReport> {
  const env = loadEnv();
  const pool = new Pool({ connectionString: env.DATABASE_URL, max: 2 });
  const db = new DbService(pool);

  try {
    return await collect({ db, staleMinutes: env.STALE_REPORT_MINUTES });
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const report = await diagnose();

  process.stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === __filename) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
