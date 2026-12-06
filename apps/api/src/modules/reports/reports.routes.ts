/**
 * Report exports — a standalone section, gated on its own `reports.export` permission.
 *
 *   GET /reports/catalog                 datasets + the companies the caller may pull   (view)
 *   GET /reports/filter-options          buyer / country / currency / product choices    (view)
 *   GET /reports/:key                    on-screen preview (JSON rows)                    (view)
 *   GET /reports/:key/export?format=…     the Excel (.xlsx) or PDF file                   (export)
 *
 * Every pull is cross-company but strictly limited to companies the caller is a member of
 * (super admins: all active companies); the heavy lifting and isolation live in collect.ts.
 */
import type { FastifyInstance } from 'fastify';
import { requireCtx, requirePerm } from '../../core/context.js';
import { badRequest } from '../../core/errors.js';
import { parseMisFilter } from '../mis/filter.js';
import { DATASETS } from './datasets.js';
import { collectReport, reportCompanies, reportFilterOptions } from './collect.js';
import { buildReportXlsx } from './xlsx.js';
import { buildReportPdf } from './pdf.js';

/** Safe filename fragment from a label. */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report';
const today = () => new Date().toISOString().slice(0, 10);

/** Trim the human filter summary the web sends, or a default. */
function filterLine(q: Record<string, unknown>): string {
  const s = typeof q.summary === 'string' ? q.summary.trim() : '';
  return s ? `Filters: ${s.slice(0, 400)}` : 'Filters: none — all records';
}

export async function reportsRoutes(app: FastifyInstance) {
  app.get('/reports/catalog', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'reports.export', 'view');
    const companies = await reportCompanies(ctx);
    return {
      datasets: DATASETS.map((d) => ({ key: d.key, label: d.label, hint: d.hint, columns: d.columns })),
      companies: companies.map((c) => ({ id: c.id, code: c.code, name: c.name })),
    };
  });

  app.get<{ Querystring: { companyId?: string } }>('/reports/filter-options', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'reports.export', 'view');
    return reportFilterOptions(ctx, req.query.companyId || null);
  });

  app.get<{ Params: { key: string }; Querystring: Record<string, string> }>('/reports/:key', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'reports.export', 'view');
    const f = parseMisFilter(req.query);
    return collectReport(ctx, req.params.key, f, req.query.companyId || null);
  });

  app.get<{ Params: { key: string }; Querystring: Record<string, string> }>('/reports/:key/export', async (req, reply) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'reports.export', 'export');
    const format = req.query.format === 'pdf' ? 'pdf' : 'xlsx';
    const f = parseMisFilter(req.query);
    const data = await collectReport(ctx, req.params.key, f, req.query.companyId || null);
    if (!data.rows.length) throw badRequest('Nothing to export', 'No rows match the current filters. Widen the dates or clear a filter and try again.');

    const scope =
      data.companies.length === 1 ? data.companies[0].name : `${data.companies.length} companies`;
    const metaLine = `${scope} · ${data.rows.length} row${data.rows.length === 1 ? '' : 's'} · generated ${today()}${data.truncated ? ' · list truncated at the row limit' : ''}`;
    const common = { label: data.label, columns: data.columns, rows: data.rows, metaLine, filterLine: filterLine(req.query) };
    const base = `${slug(data.label)}-${today()}`;

    if (format === 'pdf') {
      const body = await buildReportPdf(common);
      return reply
        .header('content-type', 'application/pdf')
        .header('cache-control', 'private, no-store')
        .header('content-disposition', `attachment; filename="${base}.pdf"`)
        .send(body);
    }
    const body = buildReportXlsx(common);
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `attachment; filename="${base}.xlsx"`)
      .send(body);
  });
}
