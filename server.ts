import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { ensureEngineBuilt, runCppEngine } from './backend/api/engine.ts';
import {
  escapeCsvField,
  getDb,
  recordAnalyticsEvent,
  recordCalculation,
  type HistoryRecord,
} from './backend/api/db.ts';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function sendValidationError(res: express.Response, message: string, code = 'ERR_VALIDATION') {
  return res.status(400).json({
    success: false,
    error: { code, category: 'validation', message },
  });
}

async function startServer() {
  ensureEngineBuilt();
  getDb();

  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // 1. Evaluate scientific expression via C++17 AST engine
  app.post('/api/v1/evaluate', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.expression !== 'string') {
      return sendValidationError(res, 'Request must include string "expression"');
    }
    const expr = body.expression.trim();
    if (!expr || expr.length > 2048) {
      return sendValidationError(res, 'Expression must be between 1 and 2048 characters');
    }

    const angleMode = body.angleMode === 'DEG' ? 'DEG' : 'RAD';
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 15) || 15));
    const includeTrace = body.includeTrace !== false;
    const recordHistory = body.recordHistory !== false;
    const category = body.category === 'standard' ? 'standard' : 'scientific';

    const engineRes = await runCppEngine<{
      expression: string;
      value: number;
      formatted: string;
      angleMode: string;
      precision: number;
      trace: Array<{ operation: string; expression: string; result: number; formatted: string }>;
    }>({
      action: 'evaluate',
      expression: expr,
      angleMode,
      precision,
      includeTrace,
    });

    if (recordHistory) {
      recordCalculation({
        expression: expr,
        result: engineRes.success && engineRes.data ? engineRes.data.formatted : 'Error',
        numericValue: engineRes.success && engineRes.data ? engineRes.data.value : null,
        category,
        angleMode,
        precision,
        status: engineRes.success ? 'success' : 'error',
        errorCode: engineRes.error?.code ?? null,
        errorMessage: engineRes.error?.message ?? null,
      });
    }

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 1b. Compiler Lab pipeline inspection (real C++ Lexer -> Parser -> AST -> Evaluator)
  app.post('/api/v1/compiler/analyze', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.expression !== 'string') {
      return sendValidationError(res, 'Request must include string "expression"');
    }
    const expr = body.expression;
    if (expr.length > 2048) {
      return sendValidationError(res, 'Expression exceeds 2048 character limit');
    }

    const angleMode = body.angleMode === 'DEG' ? 'DEG' : 'RAD';
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 15) || 15));

    const engineRes = await runCppEngine({
      action: 'compile_analyze',
      expression: expr,
      angleMode,
      precision,
    });

    if (engineRes.success) {
      recordAnalyticsEvent('compiler_analyzed', 'compiler', { expression: expr.slice(0, 120) });
    }

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 2. Graph sampling via shared C++17 AST engine
  app.post('/api/v1/graph/sample', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.expression !== 'string') {
      return sendValidationError(res, 'Graph request must include string "expression"');
    }
    const xMin = Number(body.xMin ?? -10);
    const xMax = Number(body.xMax ?? 10);
    const samples = Math.max(10, Math.min(1000, Math.round(Number(body.samples ?? 320))));
    const angleMode = body.angleMode === 'DEG' ? 'DEG' : 'RAD';
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 12) || 12));

    if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMin >= xMax) {
      return sendValidationError(res, 'xMin must be strictly less than xMax');
    }

    const engineRes = await runCppEngine({
      action: 'graph_sample',
      expression: body.expression,
      xMin,
      xMax,
      samples,
      angleMode,
      precision,
    });

    if (engineRes.success && body.logAnalytics !== false) {
      recordAnalyticsEvent('graph_plotted', 'graph', { expression: body.expression });
    }

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 3. Equation solver via C++17 engine
  app.post('/api/v1/equations/solve', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.type !== 'string') {
      return sendValidationError(res, 'Equation request must specify "type"');
    }
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 12) || 12));

    const engineRes = await runCppEngine<{
      type: string;
      roots: Array<{ label: string; formatted: string; verified: boolean }>;
    }>({
      action: 'equation_solve',
      ...body,
      precision,
    });

    const summaryExpr =
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim()
        : typeof body.equation === 'string'
        ? body.equation.trim()
        : `${body.type} equation`;

    recordCalculation({
      expression: summaryExpr,
      result:
        engineRes.success && engineRes.data?.roots
          ? engineRes.data.roots.map((r) => `${r.label}=${r.formatted}`).join(', ')
          : 'Error',
      numericValue: null,
      category: 'equation',
      angleMode: 'RAD',
      precision,
      status: engineRes.success ? 'success' : 'error',
      errorCode: engineRes.error?.code ?? null,
      errorMessage: engineRes.error?.message ?? null,
    });

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 4. Matrix calculator via C++17 engine
  app.post('/api/v1/matrix/operation', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.operation !== 'string') {
      return sendValidationError(res, 'Matrix request must specify "operation"');
    }
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 10) || 10));

    const engineRes = await runCppEngine<{
      operation: string;
      rows?: number;
      cols?: number;
      formatted?: string;
      scalarResult?: number;
      matrix?: number[][];
    }>({
      action: 'matrix_op',
      ...body,
      precision,
    });

    const summaryExpr = `matrix.${body.operation}(${body.rowsA ?? body.size ?? ''}x${body.colsA ?? body.size ?? ''})`;
    const summaryResult =
      engineRes.success && engineRes.data
        ? engineRes.data.formatted ??
          `${engineRes.data.rows}x${engineRes.data.cols} matrix`
        : 'Error';

    recordCalculation({
      expression: summaryExpr,
      result: summaryResult,
      numericValue: engineRes.data?.scalarResult ?? null,
      category: 'matrix',
      angleMode: 'RAD',
      precision,
      status: engineRes.success ? 'success' : 'error',
      errorCode: engineRes.error?.code ?? null,
      errorMessage: engineRes.error?.message ?? null,
    });

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 5. Statistics calculator via C++17 engine
  app.post('/api/v1/statistics', async (req, res) => {
    const body = req.body;
    if (!body || !Array.isArray(body.dataset)) {
      return sendValidationError(res, 'Statistics request must include numeric array "dataset"');
    }

    const engineRes = await runCppEngine<{
      count: number;
      mean: number;
      median: number;
      sampleStdDev: number;
    }>({
      action: 'statistics',
      dataset: body.dataset,
      percentile: Number(body.percentile ?? 90),
    });

    recordCalculation({
      expression: `stats(n=${body.dataset.length})`,
      result:
        engineRes.success && engineRes.data
          ? `mean=${Number(engineRes.data.mean.toPrecision(8))}, median=${Number(
              engineRes.data.median.toPrecision(8)
            )}`
          : 'Error',
      numericValue: engineRes.data?.mean ?? null,
      category: 'statistics',
      angleMode: 'RAD',
      precision: 12,
      status: engineRes.success ? 'success' : 'error',
      errorCode: engineRes.error?.code ?? null,
      errorMessage: engineRes.error?.message ?? null,
    });

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 6. Programmer 64-bit bitwise & base conversion via C++17 engine
  app.post('/api/v1/programmer/convert', async (req, res) => {
    const body = req.body;
    if (!body || typeof body.operandA !== 'string') {
      return sendValidationError(res, 'Programmer request must include string "operandA"');
    }

    const engineRes = await runCppEngine<{
      dec: string;
      hex: string;
      bin: string;
      oct: string;
    }>({
      action: 'programmer_convert',
      operation: body.operation ?? 'convert',
      base: Number(body.base ?? 10),
      signedMode: body.signedMode !== false,
      operandA: body.operandA,
      operandB: typeof body.operandB === 'string' ? body.operandB : '0',
    });

    if (body.logHistory !== false) {
      const expr =
        body.operation && body.operation !== 'convert'
          ? body.operation === 'NOT'
            ? `NOT(${body.operandA})`
            : `${body.operandA} ${body.operation} ${body.operandB ?? ''}`
          : `base${body.base ?? 10}(${body.operandA})`;

      recordCalculation({
        expression: expr,
        result:
          engineRes.success && engineRes.data
            ? `DEC:${engineRes.data.dec} HEX:0x${engineRes.data.hex}`
            : 'Error',
        numericValue: null,
        category: 'programmer',
        angleMode: 'RAD',
        precision: 15,
        status: engineRes.success ? 'success' : 'error',
        errorCode: engineRes.error?.code ?? null,
        errorMessage: engineRes.error?.message ?? null,
      });
    }

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 6b. Unit Converter via C++17 engine
  app.post('/api/v1/converter/convert', async (req, res) => {
    const body = req.body;
    if (
      !body ||
      typeof body.category !== 'string' ||
      typeof body.fromUnit !== 'string' ||
      typeof body.toUnit !== 'string'
    ) {
      return sendValidationError(
        res,
        'Converter request must include category, fromUnit, and toUnit'
      );
    }
    const value = Number(body.value ?? 0);
    if (!Number.isFinite(value)) {
      return sendValidationError(res, 'Input value must be a finite number');
    }
    const precision = Math.max(1, Math.min(15, Number(body.precision ?? 12) || 12));

    const engineRes = await runCppEngine<{
      category: string;
      fromUnit: string;
      toUnit: string;
      inputValue: number;
      result: number;
      formatted: string;
    }>({
      action: 'unit_convert',
      category: body.category,
      fromUnit: body.fromUnit,
      toUnit: body.toUnit,
      value,
      precision,
    });

    if (body.logHistory === true) {
      recordCalculation({
        expression: `${value} ${body.fromUnit} → ${body.toUnit}`,
        result:
          engineRes.success && engineRes.data
            ? `${engineRes.data.formatted} ${body.toUnit}`
            : 'Error',
        numericValue: engineRes.data?.result ?? null,
        category: 'converter',
        angleMode: 'RAD',
        precision,
        status: engineRes.success ? 'success' : 'error',
        errorCode: engineRes.error?.code ?? null,
        errorMessage: engineRes.error?.message ?? null,
      });
    }

    return res.status(engineRes.success ? 200 : 422).json(engineRes);
  });

  // 7. History retrieval with search, category, favorites filter, and pagination
  app.get('/api/v1/history', (req, res) => {
    const db = getDb();
    const search = String(req.query.search ?? '').trim();
    const category = String(req.query.category ?? 'all').trim();
    const favoritesOnly = req.query.favoritesOnly === 'true';
    const limit = Math.max(1, Math.min(200, Number(req.query.limit ?? 100) || 100));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      conditions.push('(h.expression LIKE ? OR h.result LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    if (category && category !== 'all') {
      conditions.push('h.category = ?');
      params.push(category);
    }
    if (favoritesOnly) {
      conditions.push('f.id IS NOT NULL');
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const items = db
      .prepare(
        `SELECT h.*, CASE WHEN f.id IS NOT NULL THEN 1 ELSE 0 END AS is_fav
         FROM calculation_history h
         LEFT JOIN favorites f
           ON f.item_type = 'calculation' AND f.expression_or_formula_id = CAST(h.id AS TEXT)
         ${whereClause}
         ORDER BY h.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as unknown as Array<HistoryRecord & { is_fav: number }>;

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM calculation_history h
         LEFT JOIN favorites f
           ON f.item_type = 'calculation' AND f.expression_or_formula_id = CAST(h.id AS TEXT)
         ${whereClause}`
      )
      .get(...params) as { total: number };

    res.json({
      success: true,
      data: {
        items: items.map((item) => ({
          ...item,
          is_favorite: item.is_fav === 1,
        })),
        total: countRow.total,
      },
    });
  });

  app.delete('/api/v1/history/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendValidationError(res, 'Invalid history record ID');
    }
    const db = getDb();
    db.exec('BEGIN');
    try {
      db.prepare("DELETE FROM favorites WHERE item_type = 'calculation' AND expression_or_formula_id = ?").run(
        String(id)
      );
      const info = db.prepare('DELETE FROM calculation_history WHERE id = ?').run(id);
      db.exec('COMMIT');
      return res.json({ success: true, data: { deleted: info.changes > 0 } });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  app.delete('/api/v1/history', (_req, res) => {
    const db = getDb();
    db.exec('BEGIN');
    try {
      db.prepare("DELETE FROM favorites WHERE item_type = 'calculation'").run();
      const info = db.prepare('DELETE FROM calculation_history').run();
      db.exec('COMMIT');
      return res.json({ success: true, data: { deletedCount: info.changes } });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  // 8. Export history (CSV UTF-8 or TXT, selected or all)
  app.post('/api/v1/history/export', (req, res) => {
    const body = req.body ?? {};
    const format = body.format === 'txt' ? 'txt' : 'csv';
    const ids = Array.isArray(body.ids)
      ? body.ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];

    const db = getDb();
    let rows: HistoryRecord[];
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      rows = db
        .prepare(
          `SELECT * FROM calculation_history WHERE id IN (${placeholders}) ORDER BY id DESC`
        )
        .all(...ids) as unknown as HistoryRecord[];
    } else {
      rows = db
        .prepare('SELECT * FROM calculation_history ORDER BY id DESC')
        .all() as unknown as HistoryRecord[];
    }

    if (rows.length === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'ERR_EMPTY_EXPORT',
          category: 'validation',
          message: 'No history records available to export',
        },
      });
    }

    let content = '';
    if (format === 'csv') {
      const header = ['id', 'expression', 'result', 'category', 'angle_mode', 'precision', 'status', 'timestamp'];
      const lines = [header.join(',')];
      for (const r of rows) {
        lines.push(
          [
            String(r.id),
            escapeCsvField(r.expression),
            escapeCsvField(r.result),
            escapeCsvField(r.category),
            escapeCsvField(r.angle_mode),
            String(r.precision_digits),
            escapeCsvField(r.status),
            escapeCsvField(r.created_at),
          ].join(',')
        );
      }
      content = lines.join('\r\n');
    } else {
      const lines = [
        'SmartCalc X — Calculation History Export (UTF-8)',
        `Generated: ${new Date().toISOString()}`,
        `Total Records: ${rows.length}`,
        '----------------------------------------------------------------',
      ];
      for (const r of rows) {
        lines.push(
          `[${r.created_at}] (${r.category.toUpperCase()} | ${r.angle_mode} | P${r.precision_digits}) ${r.expression} = ${r.result}`
        );
      }
      content = lines.join('\n');
    }

    const stamp = new Date().toISOString().slice(0, 10);
    return res.json({
      success: true,
      data: {
        filename: `smartcalc-history-${stamp}.${format}`,
        mimeType: format === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8',
        count: rows.length,
        content,
      },
    });
  });

  // 9. Favorites
  app.get('/api/v1/favorites', (_req, res) => {
    const db = getDb();
    const rows = db.prepare('SELECT * FROM favorites ORDER BY id DESC').all();
    res.json({ success: true, data: { items: rows } });
  });

  app.post('/api/v1/favorites/toggle', (req, res) => {
    const body = req.body;
    if (
      !body ||
      (body.itemType !== 'calculation' && body.itemType !== 'formula') ||
      typeof body.targetId !== 'string' ||
      !body.targetId.trim()
    ) {
      return sendValidationError(res, 'Invalid favorite toggle payload');
    }
    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM favorites WHERE item_type = ? AND expression_or_formula_id = ?')
      .get(body.itemType, body.targetId.trim()) as { id: number } | undefined;

    if (existing) {
      db.prepare('DELETE FROM favorites WHERE id = ?').run(existing.id);
      return res.json({ success: true, data: { favorited: false } });
    }

    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : body.targetId;
    db.prepare(
      'INSERT INTO favorites (item_type, title, expression_or_formula_id, created_at) VALUES (?, ?, ?, ?)'
    ).run(body.itemType, title, body.targetId.trim(), new Date().toISOString());
    return res.json({ success: true, data: { favorited: true } });
  });

  // 10. Formula Library
  app.get('/api/v1/formulas', (req, res) => {
    const db = getDb();
    const search = String(req.query.search ?? '').trim();
    const category = String(req.query.category ?? 'All').trim();
    const favoritesOnly = req.query.favoritesOnly === 'true';

    const conditions: string[] = [];
    const params: string[] = [];
    if (search) {
      conditions.push('(fl.name LIKE ? OR fl.description LIKE ? OR fl.expression LIKE ? OR fl.variables LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (category && category !== 'All') {
      conditions.push('fl.category = ?');
      params.push(category);
    }
    if (favoritesOnly) {
      conditions.push('f.id IS NOT NULL');
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT fl.*, CASE WHEN f.id IS NOT NULL THEN 1 ELSE 0 END AS is_fav
         FROM formula_library fl
         LEFT JOIN favorites f
           ON f.item_type = 'formula' AND f.expression_or_formula_id = fl.id
         ${where}
         ORDER BY fl.category ASC, fl.name ASC`
      )
      .all(...params) as Array<Record<string, unknown>>;

    res.json({
      success: true,
      data: {
        items: rows.map((r) => ({
          ...r,
          is_favorite: r.is_fav === 1,
        })),
      },
    });
  });

  app.post('/api/v1/formulas/:id/use', (req, res) => {
    const id = String(req.params.id ?? '').trim();
    const db = getDb();
    const formula = db.prepare('SELECT id, name, category FROM formula_library WHERE id = ?').get(id) as
      | { id: string; name: string; category: string }
      | undefined;
    if (!formula) {
      return res.status(404).json({
        success: false,
        error: { code: 'ERR_NOT_FOUND', category: 'validation', message: 'Formula not found' },
      });
    }
    recordAnalyticsEvent('formula_used', formula.category, { formulaId: formula.id, name: formula.name });
    return res.json({ success: true, data: { recorded: true } });
  });

  // 11. Analytics Dashboard (strictly derived from real SQLite data)
  app.get('/api/v1/analytics', (_req, res) => {
    const db = getDb();
    const todayPrefix = new Date().toISOString().slice(0, 10);

    const totals = db
      .prepare(
        `SELECT
           COUNT(*) AS totalCalculations,
           SUM(CASE WHEN substr(created_at, 1, 10) = ? THEN 1 ELSE 0 END) AS calculationsToday,
           SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successCount
         FROM calculation_history`
      )
      .get(todayPrefix) as { totalCalculations: number; calculationsToday: number | null; successCount: number | null };

    const distribution = db
      .prepare(
        `SELECT category, COUNT(*) AS count
         FROM calculation_history
         GROUP BY category
         ORDER BY count DESC`
      )
      .all() as Array<{ category: string; count: number }>;

    const activityRows = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count
         FROM calculation_history
         WHERE created_at >= date('now', '-13 days')
         GROUP BY day
         ORDER BY day ASC`
      )
      .all() as Array<{ day: string; count: number }>;

    // Build contiguous 14-day timeline
    const activityMap = new Map(activityRows.map((r) => [r.day, r.count]));
    const activityByDay: Array<{ day: string; count: number }> = [];
    for (let offset = 13; offset >= 0; offset--) {
      const d = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
      activityByDay.push({ day: d, count: activityMap.get(d) ?? 0 });
    }

    const recentActivity = db
      .prepare('SELECT * FROM calculation_history ORDER BY id DESC LIMIT 8')
      .all();

    const formulaUsageRows = db
      .prepare(
        `SELECT COUNT(*) AS totalFormulaUses
         FROM analytics_events
         WHERE event_type = 'formula_used'`
      )
      .get() as { totalFormulaUses: number };

    const favoriteCount = db.prepare('SELECT COUNT(*) AS count FROM favorites').get() as { count: number };

    res.json({
      success: true,
      data: {
        totalCalculations: totals.totalCalculations ?? 0,
        calculationsToday: totals.calculationsToday ?? 0,
        successCount: totals.successCount ?? 0,
        totalFormulaUses: formulaUsageRows.totalFormulaUses ?? 0,
        favoritesCount: favoriteCount.count ?? 0,
        activityByDay,
        operationDistribution: distribution,
        recentActivity,
      },
    });
  });

  // 12. Settings & Clear-All-Data
  app.get('/api/v1/settings', (_req, res) => {
    const db = getDb();
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const map: Record<string, string> = {};
    for (const r of rows) map[r.key] = r.value;
    res.json({
      success: true,
      data: {
        theme: map.theme === 'light' ? 'light' : 'dark',
        angleMode: map.angleMode === 'DEG' ? 'DEG' : 'RAD',
        precision: Math.max(1, Math.min(15, Number(map.precision ?? 15) || 15)),
      },
    });
  });

  app.put('/api/v1/settings', (req, res) => {
    const body = req.body ?? {};
    const db = getDb();
    const now = new Date().toISOString();
    const upsert = db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );

    db.exec('BEGIN');
    try {
      if (body.theme === 'dark' || body.theme === 'light') {
        upsert.run('theme', body.theme, now);
      }
      if (body.angleMode === 'RAD' || body.angleMode === 'DEG') {
        upsert.run('angleMode', body.angleMode, now);
      }
      if (body.precision !== undefined) {
        const p = Math.max(1, Math.min(15, Math.round(Number(body.precision) || 15)));
        upsert.run('precision', String(p), now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const map: Record<string, string> = {};
    for (const r of rows) map[r.key] = r.value;
    res.json({
      success: true,
      data: {
        theme: map.theme === 'light' ? 'light' : 'dark',
        angleMode: map.angleMode === 'DEG' ? 'DEG' : 'RAD',
        precision: Math.max(1, Math.min(15, Number(map.precision ?? 15) || 15)),
      },
    });
  });

  app.post('/api/v1/data/clear', (_req, res) => {
    const db = getDb();
    db.exec('BEGIN');
    try {
      // Never deletes formula_library!
      db.prepare('DELETE FROM calculation_history').run();
      db.prepare('DELETE FROM favorites').run();
      db.prepare('DELETE FROM analytics_events').run();
      db.exec('COMMIT');
      res.json({ success: true, data: { cleared: true } });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  app.get('/api/v1/project-zip', (_req, res) => {
    const zipPath = path.resolve(process.cwd(), 'public', 'SmartCalc-X.zip');
    if (!fs.existsSync(zipPath)) {
      return res.status(404).json({
        success: false,
        error: { code: 'ERR_NOT_FOUND', category: 'service', message: 'Project zip archive not found' },
      });
    }
    return res.download(zipPath, 'SmartCalc-X.zip');
  });

  // Vite middleware in dev, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`SmartCalc X server running on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SmartCalc X server:', err);
  process.exit(1);
});
